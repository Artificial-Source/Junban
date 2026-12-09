//! Check the cloud speech HTTP boundary: admit before consuming a request,
//! bound payloads, and release admission on abort or failure.

use super::*;
use crate::RequestId;
use axum::{
    body::Bytes,
    http::{HeaderMap, HeaderValue, StatusCode, header},
};
use junban_ai::{SpeechAudio, SpeechAudioFormat};

use super::handlers::synthesis_response;
use super::multipart::parse_audio_multipart;

fn multipart(content_type: &str, bytes: &[u8]) -> (HeaderMap, Bytes) {
    let boundary = "strict-boundary";
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("multipart/form-data; boundary=strict-boundary"),
    );
    let mut body = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"audio\"; filename=\"voice\"\r\nContent-Type: {content_type}\r\n\r\n"
    )
    .into_bytes();
    body.extend_from_slice(bytes);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    (headers, Bytes::from(body))
}

#[test]
fn multipart_accepts_exactly_one_bounded_audio_field() {
    let request_id = RequestId("multipart-test".into());
    let (headers, body) = multipart("audio/wav", b"audio");
    let (format, parsed) = parse_audio_multipart(&headers, &body, &request_id).unwrap();
    assert_eq!(format, SpeechAudioFormat::Wav);
    assert_eq!(&parsed[..], b"audio");
}

#[test]
fn multipart_rejects_params_duplicates_unknown_fields_and_trailing_bytes() {
    let request_id = RequestId("multipart-test".into());
    let (headers, body) = multipart("audio/wav; codecs=pcm", b"audio");
    assert_eq!(
        parse_audio_multipart(&headers, &body, &request_id)
            .unwrap_err()
            .status,
        StatusCode::UNSUPPORTED_MEDIA_TYPE
    );
    let (headers, body) = multipart("audio/wav", b"audio");
    let mut body = body.to_vec();
    body.extend_from_slice(b"epilogue");
    let body = Bytes::from(body);
    assert_eq!(
        parse_audio_multipart(&headers, &body, &request_id)
            .unwrap_err()
            .status,
        StatusCode::BAD_REQUEST
    );
    let unknown = String::from_utf8(body.to_vec())
        .unwrap()
        .replace("name=\"audio\"", "name=\"other\"");
    assert!(parse_audio_multipart(&headers, &Bytes::from(unknown), &request_id).is_err());
}

#[tokio::test]
async fn synthesis_response_is_canonical_bounded_binary() {
    let response = synthesis_response(
        SpeechAudio::new(SpeechAudioFormat::Mp3, b"canonical-audio".to_vec()).unwrap(),
    );
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CONTENT_TYPE], "audio/mpeg");
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    assert_eq!(response.headers()[header::CONTENT_LENGTH], "15");
    let bytes = axum::body::to_bytes(response.into_body(), 32)
        .await
        .unwrap();
    assert_eq!(&bytes[..], b"canonical-audio");
}

#[test]
fn synthesis_json_is_strict() {
    assert!(serde_json::from_str::<SpeechSynthesisRequest>(r#"{"text":"hello"}"#).is_ok());
    assert!(
        serde_json::from_str::<SpeechSynthesisRequest>(r#"{"text":"hello","model":"x"}"#).is_err()
    );
}

#[tokio::test]
async fn transcription_admits_before_poll_and_releases_on_error_or_abort() {
    use axum::body::Body;
    use junban_domain::{AiCredentialId, AiModelId, SpeechProviderPreset, VoiceSettings};
    use std::{
        convert::Infallible,
        pin::Pin,
        task::{Context, Poll},
    };

    struct PendingUpload {
        may_poll: bool,
    }
    impl futures_core::Stream for PendingUpload {
        type Item = Result<Bytes, Infallible>;
        fn poll_next(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Option<Self::Item>> {
            assert!(self.may_poll, "rejected upload body must not be polled");
            Poll::Pending
        }
    }
    let runtime = crate::SpeechActivitySupervisor::new();
    let id = RequestId("upload-admission".into());
    let (headers, bytes) = multipart("audio/wav", b"audio");
    let never_poll = || Body::from_stream(PendingUpload { may_poll: false });
    let mut voice = VoiceSettings::default();
    let denied = handlers::ingest_transcription(&runtime, &voice, &headers, never_poll(), &id)
        .await
        .unwrap_err();
    assert_eq!(denied.status, StatusCode::CONFLICT);
    voice.cloud_speech_enabled = true;
    voice.stt_provider = SpeechProviderPreset::OpenAi;
    voice.stt_model = Some(AiModelId::new("whisper-1").unwrap());
    voice.stt_credential_id = Some(AiCredentialId::new());
    {
        let body = Body::from_stream(PendingUpload { may_poll: true });
        let mut first = Box::pin(handlers::ingest_transcription(
            &runtime, &voice, &headers, body, &id,
        ));
        tokio::select! {
            biased;
            _ = &mut first => panic!("first upload should be waiting for bytes"),
            () = async {} => {},
        }
        let busy = handlers::ingest_transcription(&runtime, &voice, &headers, never_poll(), &id)
            .await
            .unwrap_err();
        assert_eq!(busy.status, StatusCode::CONFLICT);
    }
    assert!(
        handlers::ingest_transcription(&runtime, &voice, &headers, Body::empty(), &id)
            .await
            .is_err()
    );
    let (_permit, format, audio) =
        handlers::ingest_transcription(&runtime, &voice, &headers, Body::from(bytes), &id)
            .await
            .unwrap();
    assert_eq!(format, SpeechAudioFormat::Wav);
    assert_eq!(audio, &b"audio"[..]);
}
