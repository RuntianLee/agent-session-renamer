import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Conversation, cleanText, meaningfulUserGoal, parseJsonLines, readIfPresent } from "./context.mjs";

const SESSION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_PAGES = 100;

export function defaultAntigravityDir(env = process.env) {
  return env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), ".gemini", "antigravity");
}

function serviceBaseUrl(env) {
  const address = (env.ANTIGRAVITY_LS_ADDRESS ?? "").trim();
  const token = (env.ANTIGRAVITY_CSRF_TOKEN ?? "").trim();
  if (!address || !token) {
    throw new Error("Antigravity service unavailable (ANTIGRAVITY_LS_ADDRESS and ANTIGRAVITY_CSRF_TOKEN are required)");
  }
  const base = /^https?:\/\//i.test(address) ? address.replace(/\/+$/, "") : `http://${address}`;
  return { base, token };
}

export async function callConversationService(method, body, env = process.env) {
  const { base, token } = serviceBaseUrl(env);
  let response;
  try {
    response = await fetch(`${base}/product.v1.ConversationService/${method}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Connect-Protocol-Version": "1",
        "x-antigravity-csrf-token": token,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
  } catch (error) {
    const code = error?.cause?.code || error?.code || "connection error";
    throw new Error(`Antigravity ${method} failed (${code})`);
  }
  if (!response.ok) {
    throw new Error(`Antigravity ${method} failed (HTTP ${response.status})`);
  }
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error(`Antigravity ${method} failed (invalid JSON)`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`Antigravity ${method} failed (invalid payload)`);
  }
  return data;
}

export function isRootConversation(record) {
  if (!record || typeof record !== "object" || typeof record.id !== "string" || !SESSION_UUID.test(record.id)) {
    return false;
  }
  const parent = record.metadata?.parentConversationId;
  if (typeof parent === "string" && parent.length > 0) return false;
  const root = record.metadata?.rootConversationId;
  if (typeof root === "string" && root.length > 0 && root !== record.id) return false;
  return true;
}

function transcriptPath(antigravityDir, id) {
  return join(antigravityDir, "brain", id, ".system_generated", "logs", "transcript.jsonl");
}

function extractUserInput(content) {
  const tagged = content.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  const raw = tagged
    ? tagged[1]
    : content
      .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, " ")
      .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, " ");
  const trimmed = raw.trim();
  if (/^\/[A-Za-z0-9_:-]+$/.test(trimmed)) {
    return { goal: "", bareCommand: true };
  }
  return { goal: meaningfulUserGoal(trimmed), bareCommand: false };
}

function readTranscript(path, includeContext) {
  const conversation = new Conversation(includeContext);
  let firstAtMs = null;
  const raw = readIfPresent(path, "transcript read", "utf8");
  if (raw === null) return { conversation, firstAtMs };
  parseJsonLines(raw, entry => {
    const timestamp = entry.created_at;
    const atMs = Date.parse(timestamp);
    if (entry.type === "USER_INPUT" && entry.source === "USER_EXPLICIT" && typeof entry.content === "string") {
      if (Number.isFinite(atMs) && firstAtMs === null) firstAtMs = atMs;
      const { goal, bareCommand } = extractUserInput(entry.content);
      if (bareCommand) conversation.touch(timestamp);
      else conversation.add("user", goal, timestamp);
      return;
    }
    if (entry.type === "PLANNER_RESPONSE" && entry.source === "MODEL"
      && (!Array.isArray(entry.tool_calls) || entry.tool_calls.length === 0)
      && typeof entry.content === "string" && entry.content.trim()) {
      if (Number.isFinite(atMs) && firstAtMs === null) firstAtMs = atMs;
      conversation.add("assistant", cleanText(entry.content), timestamp);
    }
  });
  return { conversation, firstAtMs };
}

async function listRootConversations(env) {
  const seenIds = new Set();
  const seenTokens = new Set();
  const records = [];
  let pageToken = "";

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const request = { pageSize: 100, includeArchived: true, parentConversationId: "" };
    if (pageToken) request.pageToken = pageToken;
    const data = await callConversationService("ListConversations", request, env);
    const items = Array.isArray(data.conversations) ? data.conversations : [];
    for (const item of items) {
      if (!isRootConversation(item) || seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      records.push(item);
    }
    const next = typeof data.nextPageToken === "string" ? data.nextPageToken.trim() : "";
    if (!next) return records;
    if (seenTokens.has(next)) throw new Error("Antigravity ListConversations failed (pagination loop)");
    seenTokens.add(next);
    pageToken = next;
  }
  throw new Error("Antigravity ListConversations failed (exceeded page limit)");
}

// Local root Antigravity conversations that have a local transcript, newest first.
export async function antigravitySessions({
  antigravityDir,
  ids,
  limit,
  offset,
  includeContext,
  env = process.env,
}) {
  const records = await listRootConversations(env);
  const candidates = [];
  for (const record of records) {
    const path = transcriptPath(antigravityDir, record.id);
    if (!existsSync(path)) continue;
    const createdAtMs = Date.parse(record.metadata?.createTime) || 0;
    const updateAtMs = Date.parse(record.state?.updateTime) || 0;
    candidates.push({
      id: record.id,
      path,
      title: typeof record.annotations?.title === "string" ? record.annotations.title : "",
      archived: record.annotations?.archived === true,
      createdAtMs,
      recencyMs: updateAtMs || createdAtMs,
      active: Boolean(env.ANTIGRAVITY_CONVERSATION_ID && record.id === env.ANTIGRAVITY_CONVERSATION_ID),
    });
  }

  candidates.sort((a, b) => b.recencyMs - a.recencyMs || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  const selected = ids
    ? candidates.filter(candidate => ids.includes(candidate.id))
    : candidates.slice(offset, offset + limit);

  return {
    total: candidates.length,
    sessions: selected.map(candidate => {
      const transcript = readTranscript(candidate.path, includeContext);
      return {
        id: candidate.id,
        title: candidate.title,
        archived: candidate.archived,
        active: candidate.active,
        createdAtMs: candidate.createdAtMs || transcript.firstAtMs || candidate.recencyMs,
        conversation: () => transcript.conversation,
      };
    }),
  };
}

export async function renameAntigravitySession({ id, title, archived, env = process.env }) {
  if (!SESSION_UUID.test(id)) {
    throw new Error("rename failed (session ID must be a lowercase UUID)");
  }
  const existingData = await callConversationService("GetConversation", { conversationId: id }, env);
  const existing = existingData.conversation && typeof existingData.conversation === "object"
    ? existingData.conversation
    : existingData;
  if (!existing || existing.id !== id) {
    throw new Error("rename failed (conversation not found)");
  }
  if (!isRootConversation(existing)) {
    throw new Error("rename failed (subagent conversation is out of scope)");
  }

  const annotations = {};
  if (title !== undefined) annotations.title = title;
  if (archived !== undefined) annotations.archived = archived;

  const updatedData = await callConversationService("UpdateConversation", {
    conversationId: id,
    annotations,
  }, env);
  const updated = updatedData.conversation && typeof updatedData.conversation === "object"
    ? updatedData.conversation
    : updatedData;

  if (title !== undefined && updated?.annotations?.title !== title) {
    throw new Error("rename failed (title did not persist)");
  }
  if (archived !== undefined && Boolean(updated?.annotations?.archived) !== archived) {
    throw new Error("rename failed (archive state did not persist)");
  }

  return {
    id,
    title: updated?.annotations?.title ?? title ?? "",
    archived: updated?.annotations?.archived === true,
    renamed: true,
  };
}
