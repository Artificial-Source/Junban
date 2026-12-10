//! A failed accept does not end the elected primary's forwarding service.
use std::{io, time::Duration};

pub(super) async fn with_backoff<T>(mut accept: impl AsyncFnMut() -> io::Result<T>) -> T {
    let first = Duration::from_millis(25);
    let mut delay = first;
    loop {
        match accept().await {
            Ok(peer) => return peer,
            Err(error) => {
                if delay == first {
                    eprintln!("Junban could not accept an activation; retrying: {error}");
                }
                tokio::time::sleep(delay).await;
                delay = (delay * 2).min(Duration::from_secs(1));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::{UnixListener, UnixStream},
    };

    #[tokio::test]
    async fn activation_is_acknowledged_after_transient_accept_failures() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s");
        let listener = UnixListener::bind(&path).unwrap();
        let mut secondary = UnixStream::connect(&path).await.unwrap();
        secondary.write_u8(b'c').await.unwrap();
        let mut attempts = 0;
        let (mut peer, _) = with_backoff(async || {
            attempts += 1;
            if attempts <= 2 {
                return Err(io::ErrorKind::ConnectionAborted.into());
            }
            listener.accept().await
        })
        .await;
        assert_eq!(peer.read_u8().await.unwrap(), b'c');
        peer.write_u8(1).await.unwrap();
        assert_eq!(secondary.read_u8().await.unwrap(), 1);
    }
}
