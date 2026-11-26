//! Automatic attachment authenticates each TLS connection using a per-start raw
//! public key (RFC 7250). Only its fingerprint enters the private runtime record.
//! The ordinary HTTP listener remains available for browsers and explicit targets.

use std::{io, sync::Arc};

use ::aws_lc_rs::{rand::SystemRandom, signature::Ed25519KeyPair};
use axum::Router;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::net::TcpListener;
use tokio_rustls::{TlsAcceptor, rustls};
use tokio_util::{either::Either, sync::CancellationToken};

use rustls::{
    ClientConfig, DigitallySignedStruct, Error, SignatureScheme,
    client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    crypto::{WebPkiSupportedAlgorithms, aws_lc_rs, verify_tls13_signature_with_raw_key},
    pki_types::{CertificateDer, PrivatePkcs8KeyDer, ServerName, UnixTime},
};

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct OwnerKeyPin(pub [u8; 32]);

impl OwnerKeyPin {
    fn from_spki(spki: &[u8]) -> Self {
        Self(Sha256::digest(spki).into())
    }

    /// No system roots, TOFU, early data, or session resumption: every socket
    /// must prove possession of exactly this key before any HTTP is written.
    pub fn client_config(self) -> Result<ClientConfig, Error> {
        let provider = aws_lc_rs::default_provider();
        let verifier = PinnedVerifier {
            pin: self,
            algorithms: provider.signature_verification_algorithms,
        };
        let mut config = ClientConfig::builder_with_provider(Arc::new(provider))
            .with_protocol_versions(&[&rustls::version::TLS13])?
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(verifier))
            .with_no_client_auth();
        config.resumption = rustls::client::Resumption::disabled();
        Ok(config)
    }
}

#[derive(Debug)]
struct PinnedVerifier {
    pin: OwnerKeyPin,
    algorithms: WebPkiSupportedAlgorithms,
}

impl ServerCertVerifier for PinnedVerifier {
    fn requires_raw_public_keys(&self) -> bool {
        true
    }

    fn verify_server_cert(
        &self,
        key: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        _name: &ServerName<'_>,
        _ocsp: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, Error> {
        if intermediates.is_empty() && OwnerKeyPin::from_spki(key.as_ref()) == self.pin {
            Ok(ServerCertVerified::assertion())
        } else {
            Err(Error::InvalidCertificate(
                rustls::CertificateError::UnknownIssuer,
            ))
        }
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        key: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        verify_tls13_signature_with_raw_key(
            message,
            &key.as_ref().into(),
            signature,
            &self.algorithms,
        )
    }

    fn verify_tls12_signature(
        &self,
        _: &[u8],
        _: &CertificateDer<'_>,
        _: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        Err(Error::General("local discovery requires TLS 1.3".into()))
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        vec![SignatureScheme::ED25519]
    }
}

pub struct OwnerTransport {
    acceptor: TlsAcceptor,
    pin: OwnerKeyPin,
}

impl OwnerTransport {
    /// The signing key is never persisted, logged or reused after an owner exits.
    pub fn generate() -> io::Result<Self> {
        let der = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new())
            .map_err(|_| io::Error::other("could not generate local transport identity"))?;
        let key = aws_lc_rs::sign::any_eddsa_type(&PrivatePkcs8KeyDer::from(der.as_ref()))
            .map_err(io::Error::other)?;
        let spki = key
            .public_key()
            .ok_or_else(|| io::Error::other("missing local public key"))?;
        let pin = OwnerKeyPin::from_spki(spki.as_ref());
        let chain = vec![CertificateDer::from(spki.as_ref().to_vec())];
        let key = Arc::new(rustls::sign::CertifiedKey::new(chain, key));
        let mut config =
            rustls::ServerConfig::builder_with_provider(Arc::new(aws_lc_rs::default_provider()))
                .with_protocol_versions(&[&rustls::version::TLS13])
                .map_err(io::Error::other)?
                .with_no_client_auth()
                .with_cert_resolver(Arc::new(
                    rustls::server::AlwaysResolvesServerRawPublicKeys::new(key),
                ));
        config.send_tls13_tickets = 0;
        Ok(Self {
            acceptor: TlsAcceptor::from(Arc::new(config)),
            pin,
        })
    }

    pub fn pin(&self) -> OwnerKeyPin {
        self.pin
    }

    /// Serve both existing HTTP clients and pinned discovery on the same port,
    /// with the same connection cap, handshake/header deadlines and shutdown.
    pub async fn serve(
        self,
        listener: TcpListener,
        app: Router,
        stop: CancellationToken,
    ) -> io::Result<()> {
        crate::serve_http(listener, app, stop, move |socket| {
            let acceptor = self.acceptor.clone();
            async move {
                let mut first = [0];
                if socket.peek(&mut first).await? == 0 {
                    return Err(io::ErrorKind::UnexpectedEof.into());
                }
                // TLS handshake records start with a byte that cannot start an HTTP method.
                if first[0] == 0x16 {
                    if !socket.peer_addr()?.ip().is_loopback() {
                        return Err(io::ErrorKind::PermissionDenied.into());
                    }
                    Ok(Either::Right(Box::new(acceptor.accept(socket).await?)))
                } else {
                    Ok(Either::Left(socket))
                }
            }
        })
        .await
    }
}
