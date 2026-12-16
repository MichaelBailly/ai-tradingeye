use futures_util::{SinkExt, StreamExt};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message;

const OUTBOUND_BUFFER_CAPACITY: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SocketEvent {
    Open,
    Message(String),
    Closed,
}

#[derive(Debug)]
pub struct SocketHandle {
    pub outbound_tx: mpsc::Sender<String>,
    close_tx: Option<oneshot::Sender<()>>,
}

impl SocketHandle {
    pub fn new(outbound_tx: mpsc::Sender<String>, close_tx: oneshot::Sender<()>) -> Self {
        Self {
            outbound_tx,
            close_tx: Some(close_tx),
        }
    }

    pub fn try_send(&self, text: String) -> Result<(), String> {
        self.outbound_tx
            .try_send(text)
            .map_err(|_| "WebSocket outbound channel is closed or full.".to_string())
    }

    pub fn close(&mut self) {
        if let Some(tx) = self.close_tx.take() {
            let _ = tx.send(());
        }
    }
}

impl Drop for SocketHandle {
    fn drop(&mut self) {
        self.close();
    }
}

/// Transport abstraction for Alpaca WebSocket connections.
/// Production uses `TungsteniteAlpacaTransport`; tests inject a deterministic fake transport.
pub trait AlpacaWsTransport: Send + Sync {
    fn connect(
        &self,
        url: String,
        generation: u64,
        events_tx: mpsc::Sender<(u64, SocketEvent)>,
    ) -> Result<SocketHandle, String>;
}

/// Real TLS-enabled WebSocket transport backed by `tokio-tungstenite`.
#[derive(Debug, Default, Clone)]
pub struct TungsteniteAlpacaTransport;

impl TungsteniteAlpacaTransport {
    pub fn new() -> Self {
        Self
    }
}

impl AlpacaWsTransport for TungsteniteAlpacaTransport {
    fn connect(
        &self,
        url: String,
        generation: u64,
        events_tx: mpsc::Sender<(u64, SocketEvent)>,
    ) -> Result<SocketHandle, String> {
        let (outbound_tx, mut outbound_rx) = mpsc::channel::<String>(OUTBOUND_BUFFER_CAPACITY);
        let (close_tx, mut close_rx) = oneshot::channel::<()>();

        tokio::spawn(async move {
            let ws_stream = tokio::select! {
                _ = &mut close_rx => {
                    return;
                }
                result = tokio_tungstenite::connect_async(&url) => {
                    match result {
                        Ok((stream, _)) => stream,
                        Err(_) => {
                            let _ = events_tx.send((generation, SocketEvent::Closed)).await;
                            return;
                        }
                    }
                }
            };

            if events_tx
                .send((generation, SocketEvent::Open))
                .await
                .is_err()
            {
                return;
            }

            let (mut sink, mut stream) = ws_stream.split();

            loop {
                tokio::select! {
                    biased;
                    _ = &mut close_rx => {
                        while let Ok(text) = outbound_rx.try_recv() {
                            if sink.send(Message::Text(text.into())).await.is_err() {
                                break;
                            }
                        }
                        let _ = sink.close().await;
                        return;
                    }
                    outgoing = outbound_rx.recv() => {
                        let Some(text) = outgoing else {
                            let _ = sink.close().await;
                            return;
                        };
                        if sink.send(Message::Text(text.into())).await.is_err() {
                            break;
                        }
                    }
                    incoming = stream.next() => {
                        match incoming {
                            Some(Ok(Message::Text(text))) => {
                                if events_tx
                                    .send((generation, SocketEvent::Message(text.to_string())))
                                    .await
                                    .is_err()
                                {
                                    return;
                                }
                            }
                            Some(Ok(Message::Ping(payload))) => {
                                if sink.send(Message::Pong(payload)).await.is_err() {
                                    break;
                                }
                            }
                            Some(Ok(Message::Pong(_))) | Some(Ok(Message::Frame(_))) => {}
                            Some(Ok(Message::Binary(_))) => {}
                            Some(Ok(Message::Close(_))) | Some(Err(_)) | None => {
                                break;
                            }
                        }
                    }
                }
            }

            let _ = events_tx.send((generation, SocketEvent::Closed)).await;
        });

        Ok(SocketHandle::new(outbound_tx, close_tx))
    }
}
