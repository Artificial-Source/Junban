//! Test the discovered owner over its pinned connection rather than treating
//! a public health response as permission to send an operator credential.

use std::{
    fs,
    io::{BufRead, BufReader, Write},
    net::TcpStream,
    path::Path,
    sync::Arc,
    time::Duration,
};

use junban_server::{RuntimeMetadata, TOKEN_FILE};
use tokio_rustls::rustls::{ClientConnection, StreamOwned, pki_types::ServerName};

/// Exercise the hosted executable on the published private trust anchor, not
/// just plain HTTP health (which intentionally contains no proof of identity).
pub fn assert_pinned_principal(profile: &Path, metadata: &RuntimeMetadata) {
    let token = fs::read_to_string(profile.join(TOKEN_FILE)).unwrap();
    let config = metadata.owner_key_pin.client_config().unwrap();
    let name = ServerName::IpAddress(metadata.address.ip().into());
    let tls = ClientConnection::new(Arc::new(config), name).unwrap();
    let timeout = Duration::from_secs(2);
    let socket = TcpStream::connect_timeout(&metadata.address, timeout).unwrap();
    socket.set_read_timeout(Some(timeout)).unwrap();
    socket.set_write_timeout(Some(timeout)).unwrap();
    let mut stream = StreamOwned::new(tls, socket);
    write!(stream, "GET /api/v1/auth/principal HTTP/1.1\r\nHost: {}\r\nAuthorization: Bearer {}\r\nConnection: close\r\n\r\n", metadata.address, token.trim()).unwrap();
    stream.flush().unwrap();
    let mut status = String::new();
    BufReader::new(stream).read_line(&mut status).unwrap();
    assert_eq!(status.trim_end(), "HTTP/1.1 200 OK");
}
