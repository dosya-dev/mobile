import { requireOptionalNativeModule } from "expo-modules-core";

/** Where the computer is and how to know it is the right one. */
export interface ComputerTarget {
  hosts: string[];
  port: number;
  /** SHA-256 of the computer's certificate, base64url. */
  fingerprint: string;
  token: string;
}

export interface SendProgress {
  /** The library is still being walked: `files` and `bytes` will grow. */
  planning: boolean;
  files: number;
  bytes: number;
  filesDone: number;
  bytesDone: number;
  /** Files the computer already had. */
  already: number;
  failed: number;
  seconds: number;
  /** The day the photo sent last was taken, ms. Missing on a binary from before the photo wall. */
  takenAt?: number | null;
}

/** What there is to send, for the screen before it starts. */
export interface LibraryLook {
  /** Photos and videos. A Live Photo is one of them, though it is sent as two files. */
  count: number;
  /** Pictures spread evenly over the library, newest first, as data: URLs. "" where the phone has none ready. */
  tiles: string[];
}

export type SendOutcome = "done" | "cancelled" | "disconnected" | "disk_full" | "not_paired";
export type SendResult = SendProgress & { outcome: SendOutcome };

export interface ComputerTransferNative {
  /** The QR code's text, or null when the camera was closed. Rejects with `camera_denied` (iOS) or `scanner_missing` (Android). */
  scan(prefix: string, hint: string): Promise<string | null>;
  /** Rejects with the computer's own code, or `unreachable`. */
  ask(target: ComputerTarget, path: "/v1/pair" | "/v1/hello", body: object, timeoutMs: number): Promise<Record<string, unknown>>;
  deviceName(): string;
  /** Sends everything the computer does not have yet. Resolves when it ended, however it ended. */
  send(target: ComputerTarget, allowICloud: boolean): Promise<SendResult>;
  cancel(): void;
  /**
   * The same for a computer with only a browser open: the phone listens and
   * the page comes to it. Missing on a binary from before that. Returns the
   * phone's address sealed with the key of the code (base64url, 32 bytes).
   */
  openPage?(key: string): Promise<string>;
  /** Waits for the page to come. Rejects with `unreachable`. */
  askPage?(path: "/v1/hello", body: object, timeoutMs: number): Promise<Record<string, unknown>>;
  sendToPage?(allowICloud: boolean): Promise<SendResult>;
  closePage?(): void;
  /** Missing on a binary from before the photo wall. Needs access to the photos. */
  look?(tiles: number): Promise<LibraryLook>;
  addListener(event: "onTransferProgress", fn: (p: SendProgress) => void): { remove(): void };
}

/** Null on a binary from before this module: a JS update can be newer than the app. */
export const computerTransferNative = requireOptionalNativeModule<ComputerTransferNative>("DosyaComputerTransfer");
