/**
 * Whether the relaunch chain still has to queue uploads on an iPhone whose
 * photo library uploads by itself. Two engines over one ledger cost battery
 * and staging room twice; once the extension demonstrably carries the load,
 * the windows iOS gives the app stop filling the system's upload queue. They
 * go on settling, healing and probing Live Photos. A charge window also goes
 * on uploading by itself, in this process: those files count as the app's, so
 * nights that send many of them can bring the chain back. With the app on the
 * screen nothing changes.
 */

/** The product switch. Off: the chain runs beside the extension everywhere. */
export const CHAIN_RETIRE_ON_EXTENSION: boolean = false;

/** The extension's share of a week's finished files before the chain rests. */
export const RETIRE_MIN_SHARE = 0.8;
/** And how many files that has to be: a share of a handful says nothing. */
export const RETIRE_MIN_COMPLETED = 50;
/** The first iOS whose photo library runs upload extensions. */
const MIN_IOS: readonly [major: number, minor: number] = [26, 1];

export interface ChainRetirementInput {
  /** CHAIN_RETIRE_ON_EXTENSION, unless a test says otherwise. */
  retireOnExtension: boolean;
  /** On, working, and serving the workspace asked about. */
  extensionEnabled: boolean;
  extensionCompletedLast7d: number;
  /** Everything the app finished itself. */
  chainCompletedLast7d: number;
  /** Pending rows the extension can take. Does not decide anything. */
  pendingUnderHostLimit: number;
  /** Pending rows only the app can send. */
  pendingOverHostLimit: number;
  /** "26.1"; anything after the minor version is ignored. */
  iosMajorMinor: string;
}

export interface ChainRetirement {
  retire: boolean;
  /** One lowercase word, for the log. */
  reason: string;
}

function runsUploadExtensions(version: string): boolean {
  const m = /^(\d+)(?:\.(\d+))?/.exec(version);
  if (!m) return false;
  const major = Number(m[1]);
  return major > MIN_IOS[0] || (major === MIN_IOS[0] && Number(m[2] ?? 0) >= MIN_IOS[1]);
}

export function decideChainRetirement(i: ChainRetirementInput): ChainRetirement {
  const stay = (reason: string): ChainRetirement => ({ retire: false, reason });
  if (!i.retireOnExtension) return stay("switch_off");
  if (!runsUploadExtensions(i.iosMajorMinor)) return stay("ios_too_old");
  if (!i.extensionEnabled) return stay("extension_off");
  if (i.pendingOverHostLimit > 0) return stay("rows_only_the_app_can_send");
  if (i.extensionCompletedLast7d < RETIRE_MIN_COMPLETED) return stay("too_few_completed");
  const all = i.extensionCompletedLast7d + i.chainCompletedLast7d;
  if (i.extensionCompletedLast7d < all * RETIRE_MIN_SHARE) return stay("share_too_low");
  return { retire: true, reason: "extension_carries" };
}

let retireOnExtension = CHAIN_RETIRE_ON_EXTENSION;

export function chainRetirementSwitch(): boolean {
  return retireOnExtension;
}

/** Test hook; null puts the product switch back. */
export function __setChainRetirementSwitch(on: boolean | null): void {
  retireOnExtension = on ?? CHAIN_RETIRE_ON_EXTENSION;
}
