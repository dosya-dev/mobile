#!/bin/bash
# Compiles extension Swift that has no UIKit dependency with its macOS test and runs it.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
targets="$here/../../targets"
run() { # run <test file> <source files...>
  local test="$1"; shift
  local tmp; tmp="$(mktemp -d)"
  cp "$here/$test" "$tmp/main.swift"
  swiftc -o "$tmp/t" "$@" "$tmp/main.swift" 2>&1 || { echo "FAIL: compile $test"; exit 1; }
  DOSYA_LOCK_PATH="$tmp/test.lock" DOSYA_LOG_PATH="$tmp/log" "$tmp/t"
}
run refresh-lock-test.swift "$targets/_core/RefreshLock.swift" "$targets/_core/ExpiringActivity.swift"
run incoming-type-test.swift "$targets/share/IncomingType.swift"
run refresh-policy-test.swift "$targets/_core/RefreshPolicy.swift" "$targets/_core/Session.swift"
run expiring-activity-test.swift "$targets/_core/ExpiringActivity.swift"
run retry-test.swift "$targets/_core/Retry.swift" "$targets/_core/APIClient.swift" "$targets/_core/Session.swift" "$targets/_core/Models.swift" "$targets/_core/RefreshLock.swift" "$targets/_core/RefreshPolicy.swift" "$targets/_core/ExpiringActivity.swift"
run browser-model-test.swift "$targets/_ui/BrowserModel.swift" "$targets/_ui/BrowserFetching.swift" "$targets/_core/APIClient.swift" "$targets/_core/Session.swift" "$targets/_core/Models.swift" "$targets/_core/RefreshLock.swift" "$targets/_core/RefreshPolicy.swift" "$targets/_core/ExpiringActivity.swift" "$targets/_core/Retry.swift" "$targets/_core/AppLock.swift"
run app-lock-test.swift "$targets/_core/AppLock.swift" "$targets/_core/Session.swift"
run last-destination-test.swift "$targets/share/LastDestination.swift"
run link-options-test.swift "$targets/imessage/ShareLinkService.swift" "$targets/_core/APIClient.swift" "$targets/_core/Session.swift" "$targets/_core/Models.swift" "$targets/_core/RefreshLock.swift" "$targets/_core/RefreshPolicy.swift" "$targets/_core/ExpiringActivity.swift" "$targets/_core/Retry.swift"
run charge-window-test.swift "$here/../../modules/dosya-background-upload/ios/ChargeWindowState.swift"
run ledger-activity-test.swift "$here/../../modules/dosya-background-upload/ios/LedgerActivity.swift"
upload="$targets/photos-upload"
run photos-upload-test.swift "$upload/UploadCredentials.swift" "$upload/UploadRequest.swift" "$upload/UploadOutcome.swift" "$upload/UploadLedger.swift" "$upload/UploadRun.swift" "$here/../../modules/dosya-background-upload/ios/HostCredentialsFile.swift"
