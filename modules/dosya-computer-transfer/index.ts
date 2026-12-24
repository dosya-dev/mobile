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
}

export type SendOutcome = "done" | "cancelled" | "disconnected" | "disk_full" | "not_paired";
export type SendResult = SendProgress & { outcome: SendOutcome };

export interface ComputerTransferNative {
  /** The QR code's text, or null when the camera was closed. Rejects with `camera_denied`. */
  scan(prefix: string, hint: string): Promise<string | null>;
  /** Rejects with the computer's own code, or `unreachable`. */
  ask(target: ComputerTarget, path: "/v1/pair" | "/v1/hello", body: object, timeoutMs: number): Promise<Record<string, unknown>>;
  deviceName(): string;
  /** Sends everything the computer does not have yet. Resolves when it ended, however it ended. */
  send(target: ComputerTarget, allowICloud: boolean): Promise<SendResult>;
  cancel(): void;
  addListener(event: "onProgress", fn: (p: SendProgress) => void): { remove(): void };
}

/** Null on a binary from before this module: a JS update can be newer than the app. */
export const computerTransferNative = requireOptionalNativeModule<ComputerTransferNative>("DosyaComputerTransfer");
