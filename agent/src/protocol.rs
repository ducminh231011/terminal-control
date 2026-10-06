use crate::sessions::SessionMetadata;
use serde::{Deserialize, Serialize};

pub const MAX_AGENT_FRAME_BYTES: usize = 128 * 1024;

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Request {
    List,
    ListLocalTerminals,
    FocusLocalTerminal {
        id: String,
    },
    ReopenLocalTerminal {
        id: String,
    },
    LaunchTerminal {
        cwd: Option<String>,
        name: Option<String>,
    },
    GetPreferences,
    SetPreferences {
        open_locally_on_create: bool,
    },
    Create {
        name: Option<String>,
        cwd: Option<String>,
    },
    Rename {
        id: String,
        name: String,
    },
    Kill {
        id: String,
    },
    OpenLocal {
        id: String,
    },
    Import {
        id: String,
    },
    Attach {
        id: String,
        cols: u16,
        rows: u16,
    },
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AttachInput {
    Input {
        data: String,
    },
    Resize {
        cols: u16,
        rows: u16,
        #[serde(default)]
        active: bool,
    },
    Capture {
        start: i32,
        end: Option<i32>,
    },
    Refresh,
    Detach,
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AttachOutput {
    Attached { session: SessionMetadata },
    Data { data: String },
    Captured { data: String, done: bool },
    Exited,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Response {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
}

impl Response {
    pub fn ok<T: Serialize>(value: T) -> Self {
        Self {
            ok: true,
            result: Some(serde_json::to_value(value).expect("serializable agent response")),
            error: None,
            error_code: None,
        }
    }

    pub fn error_with_code(message: impl Into<String>, code: Option<&str>) -> Self {
        Self {
            ok: false,
            result: None,
            error: Some(message.into()),
            error_code: code.map(str::to_owned),
        }
    }
}
