import * as FileSystem from "expo-file-system/legacy";
import { parseVCards } from "./vcard";
import { MAX_VCF_PARSE_BYTES } from "./vcardFile";
import { t } from "@/lib/i18n";
import { addContact, requestContactsPermission } from "./contactsSource";

export interface RestoreResult { added: number; failed: number }

/**
 * Cards one restore adds. Each is a synchronous parse plus an address-book
 * write; far above any real phone's contacts, far below what a crafted file
 * under the byte cap could hold.
 */
export const MAX_RESTORE_CONTACTS = 20_000;

/**
 * Throws the "too large" error when a .vcf is over the size the editor also
 * refuses (MAX_VCF_PARSE_BYTES) or holds more cards than MAX_RESTORE_CONTACTS.
 * Parsing builds several copies of the body plus an object per card, so a
 * 24 MB file once grew to ~400 MB of heap (Strix F24). The size is checked on
 * disk before anything is read.
 */
async function readRestorableVcf(localVcfUri: string): Promise<string> {
  const tooLarge = () => new Error(t("contacts.error.thisBackupIsTooLargeToRestoreOnThisPhone"));
  const info = await FileSystem.getInfoAsync(localVcfUri);
  if (info.exists && !info.isDirectory && info.size > MAX_VCF_PARSE_BYTES) throw tooLarge();
  const vcf = await FileSystem.readAsStringAsync(localVcfUri);
  // UTF-8 never takes fewer bytes than UTF-16 code units, so this also holds
  // when the on-disk size was unavailable.
  if (vcf.length > MAX_VCF_PARSE_BYTES) throw tooLarge();
  let cards = 0;
  const begin = /^BEGIN:VCARD[ \t]*\r?$/gim;
  while (begin.exec(vcf)) {
    if (++cards > MAX_RESTORE_CONTACTS) throw tooLarge();
  }
  return vcf;
}

/**
 * Additive restore: parses a local .vcf and adds every contact via expo-contacts.
 * v1 does NOT dedup/merge against the existing address book, so re-restoring the
 * same backup creates duplicates (documented tradeoff).
 */
export async function restoreContacts(localVcfUri: string): Promise<RestoreResult> {
  // Ask for WRITE access up front - otherwise every addContactAsync silently
  // fails and the user just sees "Added 0, N failed" with no OS prompt.
  if (!(await requestContactsPermission())) {
    throw new Error(t("common.error.contactsPermissionWasDenied"));
  }
  const contacts = parseVCards(await readRestorableVcf(localVcfUri));
  if (contacts.length > MAX_RESTORE_CONTACTS) {
    throw new Error(t("contacts.error.thisBackupIsTooLargeToRestoreOnThisPhone"));
  }
  let added = 0;
  let failed = 0;
  for (const c of contacts) {
    try {
      await addContact(c);
      added += 1;
    } catch {
      failed += 1;
    }
  }
  return { added, failed };
}
