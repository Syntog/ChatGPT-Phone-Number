import fs from "node:fs/promises";
import path from "node:path";
import type { CallRecord, Contact } from "./types.js";

const dataDir = path.resolve(process.env.DATA_DIR || "data");
const contactsPath = path.join(dataDir, "contacts.json");
const callsPath = path.join(dataDir, "calls.json");

let writeQueue: Promise<void> = Promise.resolve();

async function ensureFiles() {
  await fs.mkdir(dataDir, { recursive: true });
  for (const [file, fallback] of [[contactsPath, "[]"], [callsPath, "[]"]] as const) {
    try {
      await fs.access(file);
    } catch {
      await fs.writeFile(file, fallback, "utf8");
    }
  }
}

async function readJson<T>(file: string): Promise<T> {
  await ensureFiles();
  return JSON.parse(await fs.readFile(file, "utf8")) as T;
}

async function writeJson(file: string, value: unknown) {
  writeQueue = writeQueue.then(async () => {
    const tmp = `${file}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(value, null, 2), "utf8");
    await fs.rename(tmp, file);
  });
  return writeQueue;
}

export function normalizePhone(phone: string) {
  const trimmed = (phone || "").trim();
  if (trimmed.startsWith("+")) return `+${trimmed.slice(1).replace(/\D/g, "")}`;
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  return digits ? `+${digits}` : "";
}

export async function listContacts() {
  return readJson<Contact[]>(contactsPath);
}

export async function findContact(phone: string) {
  const target = normalizePhone(phone);
  const contacts = await listContacts();
  return contacts.find(c => c.enabled !== false && normalizePhone(c.phone) === target);
}

export async function saveContact(contact: Contact) {
  const contacts = await listContacts();
  const phone = normalizePhone(contact.phone);
  const index = contacts.findIndex(c => normalizePhone(c.phone) === phone);
  const clean = { ...contact, phone, enabled: contact.enabled !== false };
  if (index >= 0) contacts[index] = clean;
  else contacts.push(clean);
  await writeJson(contactsPath, contacts);
  return clean;
}

export async function deleteContact(phone: string) {
  const target = normalizePhone(phone);
  const contacts = await listContacts();
  await writeJson(contactsPath, contacts.filter(c => normalizePhone(c.phone) !== target));
}

export async function listCalls() {
  const calls = await readJson<CallRecord[]>(callsPath);
  return calls.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export async function getCall(callSid: string) {
  const calls = await readJson<CallRecord[]>(callsPath);
  return calls.find(c => c.callSid === callSid);
}

export async function upsertCall(call: CallRecord) {
  const calls = await readJson<CallRecord[]>(callsPath);
  const index = calls.findIndex(c => c.callSid === call.callSid);
  if (index >= 0) calls[index] = { ...calls[index], ...call };
  else calls.push(call);
  await writeJson(callsPath, calls);
}

export async function patchCall(callSid: string, patch: Partial<CallRecord>) {
  const calls = await readJson<CallRecord[]>(callsPath);
  const index = calls.findIndex(c => c.callSid === callSid);
  if (index < 0) return;
  calls[index] = { ...calls[index], ...patch };
  await writeJson(callsPath, calls);
}
