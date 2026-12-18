import type { VaultRecord } from '@/types/vault'

const DB_NAME = `docsplus_vaults`
const STORE_NAME = `vaults`
const DB_VERSION = 1

function openVaultDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)

    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: `id` })
      }
    }

    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function getAllVaultRecords(): Promise<VaultRecord[]> {
  const db = await openVaultDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, `readonly`)
    const request = tx.objectStore(STORE_NAME).getAll()
    request.onsuccess = () => resolve((request.result ?? []) as VaultRecord[])
    request.onerror = () => reject(request.error)
    tx.oncomplete = () => db.close()
  })
}

export async function getVaultRecord(id: string): Promise<VaultRecord | null> {
  const db = await openVaultDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, `readonly`)
    const request = tx.objectStore(STORE_NAME).get(id)
    request.onsuccess = () => resolve((request.result ?? null) as VaultRecord | null)
    request.onerror = () => reject(request.error)
    tx.oncomplete = () => db.close()
  })
}

export async function putVaultRecord(record: VaultRecord): Promise<void> {
  const db = await openVaultDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, `readwrite`)
    tx.objectStore(STORE_NAME).put(record)
    tx.oncomplete = () => {
      db.close()
      resolve()
    }
    tx.onerror = () => {
      db.close()
      reject(tx.error)
    }
  })
}

export async function deleteVaultRecord(id: string): Promise<void> {
  const db = await openVaultDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, `readwrite`)
    tx.objectStore(STORE_NAME).delete(id)
    tx.oncomplete = () => {
      db.close()
      resolve()
    }
    tx.onerror = () => {
      db.close()
      reject(tx.error)
    }
  })
}
