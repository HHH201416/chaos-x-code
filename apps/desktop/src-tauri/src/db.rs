//! SQLite persistence (settings, providers, projects, threads, messages, tool calls,
//! approvals, audit logs, tasks, checkpoints). Uses the Windows-provided winsqlite3.dll.

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

use crate::models::{AppSettings, ProviderRow};

pub fn now_iso() -> String {
    Utc::now().to_rfc3339()
}

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 100,
  base_url TEXT NOT NULL DEFAULT '',
  default_model TEXT NOT NULL DEFAULT '',
  custom_models TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_opened_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS threads (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  title TEXT NOT NULL,
  provider_id TEXT,
  model TEXT,
  status TEXT NOT NULL DEFAULT 'idle',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  reasoning TEXT,
  tool_calls TEXT,
  tool_call_id TEXT,
  created_at TEXT NOT NULL,
  reasoning_ms INTEGER
);
CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_id);
CREATE TABLE IF NOT EXISTS tool_calls (
  id TEXT PRIMARY KEY,
  thread_id TEXT,
  name TEXT NOT NULL,
  arguments TEXT NOT NULL,
  status TEXT NOT NULL,
  result TEXT,
  error TEXT,
  approval_id TEXT,
  checkpoint_id TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  thread_id TEXT,
  tool_call_id TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  path TEXT,
  command TEXT,
  diff TEXT,
  before_content TEXT,
  after_content TEXT,
  args_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',
  modified_args TEXT,
  additions INTEGER NOT NULL DEFAULT 0,
  deletions INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  result TEXT
);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  thread_id TEXT,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS plans (
  thread_id TEXT PRIMARY KEY,
  steps_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS todos (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'medium',
  due_at TEXT,
  completed INTEGER NOT NULL DEFAULT 0,
  thread_id TEXT,
  project_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS knowledge_notes (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS automations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  interval_minutes INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS checkpoints (
  id TEXT PRIMARY KEY,
  thread_id TEXT,
  file_path TEXT NOT NULL,
  tool TEXT NOT NULL,
  additions INTEGER NOT NULL DEFAULT 0,
  deletions INTEGER NOT NULL DEFAULT 0,
  before_content TEXT NOT NULL DEFAULT '',
  after_content TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  restored INTEGER NOT NULL DEFAULT 0
);

-- v0.1.6 云同步：本地离线 outbox、对象 revision 映射与回放保护。
CREATE TABLE IF NOT EXISTS sync_apply_guard (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  applying INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO sync_apply_guard (id, applying) VALUES (1, 0);
CREATE TABLE IF NOT EXISTS sync_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  collection TEXT NOT NULL,
  object_id TEXT NOT NULL,
  op TEXT NOT NULL DEFAULT 'upsert',
  payload_json TEXT,
  base_revision INTEGER,
  updated_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(collection, object_id)
);
CREATE TABLE IF NOT EXISTS sync_revisions (
  collection TEXT NOT NULL,
  object_id TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT,
  deleted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (collection, object_id)
);

CREATE TRIGGER IF NOT EXISTS trg_sync_projects_ai AFTER INSERT ON projects
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('projects', NEW.id, 'upsert',
    json_object('id', NEW.id, 'name', NEW.name, 'path', NEW.path, 'createdAt', NEW.created_at, 'lastOpenedAt', NEW.last_opened_at),
    (SELECT revision FROM sync_revisions WHERE collection = 'projects' AND object_id = NEW.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_sync_projects_au AFTER UPDATE ON projects
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('projects', NEW.id, 'upsert',
    json_object('id', NEW.id, 'name', NEW.name, 'path', NEW.path, 'createdAt', NEW.created_at, 'lastOpenedAt', NEW.last_opened_at),
    (SELECT revision FROM sync_revisions WHERE collection = 'projects' AND object_id = NEW.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_sync_projects_ad AFTER DELETE ON projects
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('projects', OLD.id, 'delete', NULL,
    (SELECT revision FROM sync_revisions WHERE collection = 'projects' AND object_id = OLD.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = 'delete', payload_json = NULL, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;

CREATE TRIGGER IF NOT EXISTS trg_sync_threads_ai AFTER INSERT ON threads
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('threads', NEW.id, 'upsert',
    json_object('id', NEW.id, 'projectId', NEW.project_id, 'title', NEW.title, 'providerId', NEW.provider_id, 'model', NEW.model, 'status', NEW.status, 'createdAt', NEW.created_at, 'updatedAt', NEW.updated_at),
    (SELECT revision FROM sync_revisions WHERE collection = 'threads' AND object_id = NEW.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_sync_threads_au AFTER UPDATE ON threads
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('threads', NEW.id, 'upsert',
    json_object('id', NEW.id, 'projectId', NEW.project_id, 'title', NEW.title, 'providerId', NEW.provider_id, 'model', NEW.model, 'status', NEW.status, 'createdAt', NEW.created_at, 'updatedAt', NEW.updated_at),
    (SELECT revision FROM sync_revisions WHERE collection = 'threads' AND object_id = NEW.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_sync_threads_ad AFTER DELETE ON threads
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('threads', OLD.id, 'delete', NULL,
    (SELECT revision FROM sync_revisions WHERE collection = 'threads' AND object_id = OLD.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = 'delete', payload_json = NULL, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;

DROP TRIGGER IF EXISTS trg_sync_messages_ai;
CREATE TRIGGER IF NOT EXISTS trg_sync_messages_ai AFTER INSERT ON messages
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('messages', NEW.id, 'upsert',
    json_object('id', NEW.id, 'threadId', NEW.thread_id, 'role', NEW.role, 'content', NEW.content, 'reasoning', NEW.reasoning, 'toolCalls', CASE WHEN NEW.tool_calls IS NULL OR NEW.tool_calls = '' THEN NULL WHEN json_valid(NEW.tool_calls) THEN json(NEW.tool_calls) ELSE NULL END, 'toolCallId', NEW.tool_call_id, 'reasoningMs', NEW.reasoning_ms, 'createdAt', NEW.created_at),
    (SELECT revision FROM sync_revisions WHERE collection = 'messages' AND object_id = NEW.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
DROP TRIGGER IF EXISTS trg_sync_messages_au;
CREATE TRIGGER IF NOT EXISTS trg_sync_messages_au AFTER UPDATE ON messages
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('messages', NEW.id, 'upsert',
    json_object('id', NEW.id, 'threadId', NEW.thread_id, 'role', NEW.role, 'content', NEW.content, 'reasoning', NEW.reasoning, 'toolCalls', CASE WHEN NEW.tool_calls IS NULL OR NEW.tool_calls = '' THEN NULL WHEN json_valid(NEW.tool_calls) THEN json(NEW.tool_calls) ELSE NULL END, 'toolCallId', NEW.tool_call_id, 'reasoningMs', NEW.reasoning_ms, 'createdAt', NEW.created_at),
    (SELECT revision FROM sync_revisions WHERE collection = 'messages' AND object_id = NEW.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_sync_messages_ad AFTER DELETE ON messages
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('messages', OLD.id, 'delete', NULL,
    (SELECT revision FROM sync_revisions WHERE collection = 'messages' AND object_id = OLD.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = 'delete', payload_json = NULL, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;

CREATE TRIGGER IF NOT EXISTS trg_sync_todos_ai AFTER INSERT ON todos
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('todos', NEW.id, 'upsert',
    json_object('id', NEW.id, 'title', NEW.title, 'notes', NEW.notes, 'priority', NEW.priority, 'dueAt', NEW.due_at, 'completed', CASE WHEN NEW.completed != 0 THEN json('true') ELSE json('false') END, 'threadId', NEW.thread_id, 'projectId', NEW.project_id, 'createdAt', NEW.created_at, 'updatedAt', NEW.updated_at),
    (SELECT revision FROM sync_revisions WHERE collection = 'todos' AND object_id = NEW.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_sync_todos_au AFTER UPDATE ON todos
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('todos', NEW.id, 'upsert',
    json_object('id', NEW.id, 'title', NEW.title, 'notes', NEW.notes, 'priority', NEW.priority, 'dueAt', NEW.due_at, 'completed', CASE WHEN NEW.completed != 0 THEN json('true') ELSE json('false') END, 'threadId', NEW.thread_id, 'projectId', NEW.project_id, 'createdAt', NEW.created_at, 'updatedAt', NEW.updated_at),
    (SELECT revision FROM sync_revisions WHERE collection = 'todos' AND object_id = NEW.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_sync_todos_ad AFTER DELETE ON todos
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('todos', OLD.id, 'delete', NULL,
    (SELECT revision FROM sync_revisions WHERE collection = 'todos' AND object_id = OLD.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = 'delete', payload_json = NULL, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;

DROP TRIGGER IF EXISTS trg_sync_settings_ai;
CREATE TRIGGER IF NOT EXISTS trg_sync_settings_ai AFTER INSERT ON settings
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('settings', NEW.key, 'upsert', json_object('key', NEW.key, 'value', NEW.value),
    (SELECT revision FROM sync_revisions WHERE collection = 'settings' AND object_id = NEW.key),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
DROP TRIGGER IF EXISTS trg_sync_settings_au;
CREATE TRIGGER IF NOT EXISTS trg_sync_settings_au AFTER UPDATE ON settings
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('settings', NEW.key, 'upsert', json_object('key', NEW.key, 'value', NEW.value),
    (SELECT revision FROM sync_revisions WHERE collection = 'settings' AND object_id = NEW.key),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
DROP TRIGGER IF EXISTS trg_sync_settings_ad;
CREATE TRIGGER IF NOT EXISTS trg_sync_settings_ad AFTER DELETE ON settings
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('settings', OLD.key, 'delete', NULL,
    (SELECT revision FROM sync_revisions WHERE collection = 'settings' AND object_id = OLD.key),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = 'delete', payload_json = NULL, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;

CREATE TRIGGER IF NOT EXISTS trg_sync_providers_ai AFTER INSERT ON providers
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('provider_metadata', NEW.id, 'upsert',
    json_object('id', NEW.id, 'name', NEW.name, 'enabled', CASE WHEN NEW.enabled != 0 THEN json('true') ELSE json('false') END, 'priority', NEW.priority, 'baseUrl', NEW.base_url, 'defaultModel', NEW.default_model, 'customModels', CASE WHEN json_valid(NEW.custom_models) THEN json(NEW.custom_models) ELSE json('[]') END),
    (SELECT revision FROM sync_revisions WHERE collection = 'provider_metadata' AND object_id = NEW.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_sync_providers_au AFTER UPDATE ON providers
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('provider_metadata', NEW.id, 'upsert',
    json_object('id', NEW.id, 'name', NEW.name, 'enabled', CASE WHEN NEW.enabled != 0 THEN json('true') ELSE json('false') END, 'priority', NEW.priority, 'baseUrl', NEW.base_url, 'defaultModel', NEW.default_model, 'customModels', CASE WHEN json_valid(NEW.custom_models) THEN json(NEW.custom_models) ELSE json('[]') END),
    (SELECT revision FROM sync_revisions WHERE collection = 'provider_metadata' AND object_id = NEW.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;

CREATE TRIGGER IF NOT EXISTS trg_sync_checkpoints_ai AFTER INSERT ON checkpoints
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('checkpoints', NEW.id, 'upsert',
    json_object('id', NEW.id, 'threadId', NEW.thread_id, 'filePath', NEW.file_path, 'tool', NEW.tool, 'additions', NEW.additions, 'deletions', NEW.deletions, 'createdAt', NEW.created_at, 'restored', CASE WHEN NEW.restored != 0 THEN json('true') ELSE json('false') END),
    (SELECT revision FROM sync_revisions WHERE collection = 'checkpoints' AND object_id = NEW.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_sync_checkpoints_au AFTER UPDATE ON checkpoints
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('checkpoints', NEW.id, 'upsert',
    json_object('id', NEW.id, 'threadId', NEW.thread_id, 'filePath', NEW.file_path, 'tool', NEW.tool, 'additions', NEW.additions, 'deletions', NEW.deletions, 'createdAt', NEW.created_at, 'restored', CASE WHEN NEW.restored != 0 THEN json('true') ELSE json('false') END),
    (SELECT revision FROM sync_revisions WHERE collection = 'checkpoints' AND object_id = NEW.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_sync_checkpoints_ad AFTER DELETE ON checkpoints
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('checkpoints', OLD.id, 'delete', NULL,
    (SELECT revision FROM sync_revisions WHERE collection = 'checkpoints' AND object_id = OLD.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = 'delete', payload_json = NULL, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
-- v0.1.9 全量应用数据同步：工具调用 / 计划 / 任务 / 知识笔记 / 自动化。
CREATE TRIGGER IF NOT EXISTS trg_sync_tool_calls_ai AFTER INSERT ON tool_calls
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('tool_calls', NEW.id, 'upsert',
    json_object('id', NEW.id, 'threadId', NEW.thread_id, 'name', NEW.name, 'arguments', NEW.arguments, 'status', NEW.status, 'result', NEW.result, 'error', NEW.error, 'approvalId', NEW.approval_id, 'checkpointId', NEW.checkpoint_id, 'createdAt', NEW.created_at, 'finishedAt', NEW.finished_at),
    (SELECT revision FROM sync_revisions WHERE collection = 'tool_calls' AND object_id = NEW.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_sync_tool_calls_au AFTER UPDATE ON tool_calls
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('tool_calls', NEW.id, 'upsert',
    json_object('id', NEW.id, 'threadId', NEW.thread_id, 'name', NEW.name, 'arguments', NEW.arguments, 'status', NEW.status, 'result', NEW.result, 'error', NEW.error, 'approvalId', NEW.approval_id, 'checkpointId', NEW.checkpoint_id, 'createdAt', NEW.created_at, 'finishedAt', NEW.finished_at),
    (SELECT revision FROM sync_revisions WHERE collection = 'tool_calls' AND object_id = NEW.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_sync_tool_calls_ad AFTER DELETE ON tool_calls
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('tool_calls', OLD.id, 'delete', NULL,
    (SELECT revision FROM sync_revisions WHERE collection = 'tool_calls' AND object_id = OLD.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = 'delete', payload_json = NULL, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;

CREATE TRIGGER IF NOT EXISTS trg_sync_plans_ai AFTER INSERT ON plans
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('plans', NEW.thread_id, 'upsert',
    json_object('threadId', NEW.thread_id, 'stepsJson', NEW.steps_json, 'updatedAt', NEW.updated_at),
    (SELECT revision FROM sync_revisions WHERE collection = 'plans' AND object_id = NEW.thread_id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_sync_plans_au AFTER UPDATE ON plans
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('plans', NEW.thread_id, 'upsert',
    json_object('threadId', NEW.thread_id, 'stepsJson', NEW.steps_json, 'updatedAt', NEW.updated_at),
    (SELECT revision FROM sync_revisions WHERE collection = 'plans' AND object_id = NEW.thread_id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_sync_plans_ad AFTER DELETE ON plans
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('plans', OLD.thread_id, 'delete', NULL,
    (SELECT revision FROM sync_revisions WHERE collection = 'plans' AND object_id = OLD.thread_id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = 'delete', payload_json = NULL, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;

CREATE TRIGGER IF NOT EXISTS trg_sync_tasks_ai AFTER INSERT ON tasks
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('tasks', NEW.id, 'upsert',
    json_object('id', NEW.id, 'threadId', NEW.thread_id, 'title', NEW.title, 'status', NEW.status, 'createdAt', NEW.created_at, 'updatedAt', NEW.updated_at),
    (SELECT revision FROM sync_revisions WHERE collection = 'tasks' AND object_id = NEW.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_sync_tasks_au AFTER UPDATE ON tasks
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('tasks', NEW.id, 'upsert',
    json_object('id', NEW.id, 'threadId', NEW.thread_id, 'title', NEW.title, 'status', NEW.status, 'createdAt', NEW.created_at, 'updatedAt', NEW.updated_at),
    (SELECT revision FROM sync_revisions WHERE collection = 'tasks' AND object_id = NEW.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_sync_tasks_ad AFTER DELETE ON tasks
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('tasks', OLD.id, 'delete', NULL,
    (SELECT revision FROM sync_revisions WHERE collection = 'tasks' AND object_id = OLD.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = 'delete', payload_json = NULL, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;

CREATE TRIGGER IF NOT EXISTS trg_sync_knowledge_ai AFTER INSERT ON knowledge_notes
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('knowledge_notes', NEW.id, 'upsert',
    json_object('id', NEW.id, 'title', NEW.title, 'content', NEW.content, 'tags', NEW.tags, 'createdAt', NEW.created_at, 'updatedAt', NEW.updated_at),
    (SELECT revision FROM sync_revisions WHERE collection = 'knowledge_notes' AND object_id = NEW.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_sync_knowledge_au AFTER UPDATE ON knowledge_notes
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('knowledge_notes', NEW.id, 'upsert',
    json_object('id', NEW.id, 'title', NEW.title, 'content', NEW.content, 'tags', NEW.tags, 'createdAt', NEW.created_at, 'updatedAt', NEW.updated_at),
    (SELECT revision FROM sync_revisions WHERE collection = 'knowledge_notes' AND object_id = NEW.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_sync_knowledge_ad AFTER DELETE ON knowledge_notes
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('knowledge_notes', OLD.id, 'delete', NULL,
    (SELECT revision FROM sync_revisions WHERE collection = 'knowledge_notes' AND object_id = OLD.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = 'delete', payload_json = NULL, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;

CREATE TRIGGER IF NOT EXISTS trg_sync_automations_ai AFTER INSERT ON automations
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('automations', NEW.id, 'upsert',
    json_object('id', NEW.id, 'name', NEW.name, 'prompt', NEW.prompt, 'intervalMinutes', NEW.interval_minutes, 'enabled', CASE WHEN NEW.enabled != 0 THEN json('true') ELSE json('false') END, 'lastRunAt', NEW.last_run_at, 'createdAt', NEW.created_at, 'updatedAt', NEW.updated_at),
    (SELECT revision FROM sync_revisions WHERE collection = 'automations' AND object_id = NEW.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_sync_automations_au AFTER UPDATE ON automations
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('automations', NEW.id, 'upsert',
    json_object('id', NEW.id, 'name', NEW.name, 'prompt', NEW.prompt, 'intervalMinutes', NEW.interval_minutes, 'enabled', CASE WHEN NEW.enabled != 0 THEN json('true') ELSE json('false') END, 'lastRunAt', NEW.last_run_at, 'createdAt', NEW.created_at, 'updatedAt', NEW.updated_at),
    (SELECT revision FROM sync_revisions WHERE collection = 'automations' AND object_id = NEW.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = excluded.op, payload_json = excluded.payload_json, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_sync_automations_ad AFTER DELETE ON automations
WHEN (SELECT applying FROM sync_apply_guard WHERE id = 1) = 0
BEGIN
  INSERT INTO sync_outbox (collection, object_id, op, payload_json, base_revision, updated_at, created_at)
  VALUES ('automations', OLD.id, 'delete', NULL,
    (SELECT revision FROM sync_revisions WHERE collection = 'automations' AND object_id = OLD.id),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(collection, object_id) DO UPDATE SET op = 'delete', payload_json = NULL, updated_at = excluded.updated_at, attempts = 0, last_error = NULL;
END;
"#;

pub fn open_db(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建数据库目录失败：{}", e))?;
    }
    let conn = Connection::open(path).map_err(|e| format!("打开 SQLite 数据库失败：{}", e))?;
    conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;")
        .map_err(|e| e.to_string())?;
    conn.execute_batch(SCHEMA).map_err(|e| format!("初始化数据库表失败：{}", e))?;
    // Lightweight migrations for databases created by older versions.
    let _ = conn.execute("ALTER TABLE messages ADD COLUMN reasoning_ms INTEGER", []);
    // 首次建库时的默认种子数据不属于用户修改：回放保护打开期间写入，
    // 避免默认 providers / settings 被同步触发器塞进离线 outbox 并覆盖云端。
    conn.execute("UPDATE sync_apply_guard SET applying = 1 WHERE id = 1", [])
        .map_err(|e| e.to_string())?;
    let seed_result = seed(&conn);
    let reset = conn.execute("UPDATE sync_apply_guard SET applying = 0 WHERE id = 1", []);
    seed_result?;
    reset.map_err(|e| e.to_string())?;
    Ok(conn)
}

fn seed(conn: &Connection) -> Result<(), String> {
    let now = now_iso();
    let defaults = [
        ("deepseek", "DeepSeek", 1, 1, "https://api.deepseek.com/v1", "deepseek-chat"),
        ("codex", "Codex", 0, 2, "https://api.openai.com/v1", "gpt-5-codex"),
        ("dsh", "DSH", 0, 3, "", ""),
        ("workbuddy", "WorkBuddy", 0, 4, "", ""),
    ];
    for (id, name, enabled, priority, base_url, default_model) in defaults {
        conn.execute(
            "INSERT OR IGNORE INTO providers (id, name, enabled, priority, base_url, default_model, custom_models, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, '[]', ?7)",
            params![id, name, enabled, priority, base_url, default_model, now],
        )
        .map_err(|e| e.to_string())?;
    }
    let d = AppSettings::default();
    let seeds: Vec<(&str, String)> = vec![
        ("approvalMode", d.approval_mode.clone()),
        ("chatMode", d.chat_mode.clone()),
        ("commandWhitelist", serde_json::to_string(&d.command_whitelist).unwrap_or_else(|_| "[]".into())),
        ("workspaceRestriction", d.workspace_restriction.to_string()),
        ("defaultProvider", d.default_provider.clone()),
        ("defaultModel", d.default_model.clone()),
        ("workbuddyConsent", d.workbuddy_consent.to_string()),
        ("networkHealthCheck", d.network_health_check.to_string()),
        ("fullAccess", d.full_access.to_string()),
        ("selfModifyAutoApply", d.self_modify_auto_apply.to_string()),
        ("kernelPrivacy", d.kernel_privacy.to_string()),
        ("kernelAntiTamper", d.kernel_anti_tamper.to_string()),
    ];
    for (k, v) in seeds {
        conn.execute(
            "INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)",
            params![k, v, now],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn get_setting(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row("SELECT value FROM settings WHERE key = ?1", params![key], |r| r.get::<_, String>(0))
        .optional()
        .ok()
        .flatten()
}

pub fn set_setting(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    conn.execute(
        "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![key, value, now_iso()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn get_settings(conn: &Connection) -> AppSettings {
    let d = AppSettings::default();
    let b = |key: &str, def: bool| get_setting(conn, key).map(|v| v == "true").unwrap_or(def);
    let whitelist = get_setting(conn, "commandWhitelist")
        .and_then(|v| serde_json::from_str::<Vec<String>>(&v).ok())
        .unwrap_or(d.command_whitelist.clone());
    let chat_mode = get_setting(conn, "chatMode")
        .filter(|m| matches!(m.as_str(), "ask" | "build" | "plan" | "goal"))
        .unwrap_or(d.chat_mode);
    let full_access = b("fullAccess", d.full_access);
    // v0.1.12：完全权限在 Build / Goal 下解除工作区沙箱；Ask / Plan 始终保留沙箱。
    let sandbox_lifted = full_access && matches!(chat_mode.as_str(), "build" | "goal");
    AppSettings {
        approval_mode: get_setting(conn, "approvalMode").unwrap_or(d.approval_mode),
        chat_mode,
        command_whitelist: whitelist,
        workspace_restriction: !sandbox_lifted,
        default_provider: get_setting(conn, "defaultProvider").unwrap_or(d.default_provider),
        default_model: get_setting(conn, "defaultModel").unwrap_or(d.default_model),
        last_workspace_id: get_setting(conn, "lastWorkspaceId").filter(|s| !s.is_empty()),
        workbuddy_consent: b("workbuddyConsent", d.workbuddy_consent),
        network_health_check: b("networkHealthCheck", d.network_health_check),
        full_access,
        self_modify_auto_apply: b("selfModifyAutoApply", d.self_modify_auto_apply),
        kernel_privacy: b("kernelPrivacy", d.kernel_privacy),
        kernel_anti_tamper: b("kernelAntiTamper", d.kernel_anti_tamper),
    }
}

pub fn save_settings(conn: &Connection, s: &AppSettings) -> Result<(), String> {
    set_setting(conn, "approvalMode", &s.approval_mode)?;
    set_setting(conn, "chatMode", &s.chat_mode)?;
    set_setting(conn, "commandWhitelist", &serde_json::to_string(&s.command_whitelist).unwrap_or_else(|_| "[]".into()))?;
    set_setting(conn, "workspaceRestriction", if s.workspace_restriction { "true" } else { "false" })?;
    set_setting(conn, "defaultProvider", &s.default_provider)?;
    set_setting(conn, "defaultModel", &s.default_model)?;
    set_setting(conn, "lastWorkspaceId", s.last_workspace_id.as_deref().unwrap_or(""))?;
    set_setting(conn, "workbuddyConsent", if s.workbuddy_consent { "true" } else { "false" })?;
    set_setting(conn, "networkHealthCheck", if s.network_health_check { "true" } else { "false" })?;
    set_setting(conn, "fullAccess", if s.full_access { "true" } else { "false" })?;
    set_setting(conn, "selfModifyAutoApply", if s.self_modify_auto_apply { "true" } else { "false" })?;
    set_setting(conn, "kernelPrivacy", if s.kernel_privacy { "true" } else { "false" })?;
    set_setting(conn, "kernelAntiTamper", if s.kernel_anti_tamper { "true" } else { "false" })?;
    Ok(())
}

pub fn list_provider_rows(conn: &Connection) -> Result<Vec<ProviderRow>, String> {
    let mut stmt = conn
        .prepare("SELECT id, name, enabled, priority, base_url, default_model, custom_models FROM providers ORDER BY priority ASC, id ASC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            let custom: String = row.get(6)?;
            Ok(ProviderRow {
                id: row.get(0)?,
                name: row.get(1)?,
                enabled: row.get::<_, i64>(2)? != 0,
                priority: row.get(3)?,
                base_url: row.get(4)?,
                default_model: row.get(5)?,
                custom_models: serde_json::from_str(&custom).unwrap_or_default(),
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

pub fn provider_row(conn: &Connection, id: &str) -> Result<ProviderRow, String> {
    list_provider_rows(conn)?
        .into_iter()
        .find(|p| p.id == id)
        .ok_or_else(|| format!("未知的 Provider：{}", id))
}
