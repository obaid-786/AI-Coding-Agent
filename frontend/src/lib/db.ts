import Dexie, { type Table } from 'dexie'
import type { ChatRecord, Checkpoint, FileRecord, Msg, Project } from './types'

class CodePilotDB extends Dexie {
  projects!: Table<Project, string>
  files!: Table<FileRecord, string>
  chats!: Table<ChatRecord, string>
  messages!: Table<Msg, string>
  checkpoints!: Table<Checkpoint, string>
  kv!: Table<{ key: string; value: unknown }, string>

  constructor() {
    super('codepilot')
    this.version(1).stores({
      projects: 'id, updatedAt',
      files: 'key, projectId',
      chats: 'id, projectId, updatedAt',
      messages: 'id, chatId, createdAt',
      checkpoints: 'id, projectId, createdAt',
      kv: 'key',
    })
  }
}

export const db = new CodePilotDB()

export async function kvGet<T>(key: string): Promise<T | undefined> {
  const row = await db.kv.get(key)
  return row?.value as T | undefined
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  await db.kv.put({ key, value })
}

export const fileKey = (projectId: string, path: string) => `${projectId}:${path}`
