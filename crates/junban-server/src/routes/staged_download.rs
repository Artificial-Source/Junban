//! Stream a staged artifact while retaining its file, cleanup and admission
//! permit for the response body’s lifetime.

use std::{
    io,
    pin::Pin,
    task::{Context, Poll},
};

use axum::{
    body::{Body, Bytes},
    http::{HeaderValue, header},
    response::Response,
};
use futures_core::Stream;
use junban_app::StagedFile;
use tokio_util::io::ReaderStream;

use crate::StagedArtifactPermit;

/// The response body owns the open file, its cleanup, and the staging permit, in drop order.
pub(super) struct StagedDownload {
    inner: ReaderStream<tokio::fs::File>,
    staged: StagedFile,
    _permit: StagedArtifactPermit,
}

impl StagedDownload {
    pub(super) async fn open(staged: StagedFile, permit: StagedArtifactPermit) -> io::Result<Self> {
        let file = tokio::fs::File::open(staged.path()).await?;
        Ok(Self {
            inner: ReaderStream::new(file),
            staged,
            _permit: permit,
        })
    }

    pub(super) fn attachment(self, content_type: &'static str, filename: &str) -> Response {
        let length = self.staged.len();
        let mut response = Response::new(Body::from_stream(self));
        let headers = response.headers_mut();
        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
        headers.insert(
            header::CONTENT_DISPOSITION,
            HeaderValue::from_str(&format!("attachment; filename=\"{filename}\""))
                .unwrap_or_else(|_| HeaderValue::from_static("attachment")),
        );
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        headers.insert(header::CONTENT_LENGTH, HeaderValue::from(length));
        response
    }
}

impl Stream for StagedDownload {
    type Item = Result<Bytes, io::Error>;

    fn poll_next(self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        Pin::new(&mut self.get_mut().inner).poll_next(context)
    }
}
