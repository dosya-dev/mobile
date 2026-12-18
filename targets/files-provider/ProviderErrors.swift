import FileProvider
import Foundation

/// Maps anything thrown while serving iOS onto the error domains the File
/// Provider framework understands, so it knows whether to retry, ask the user to
/// sign in, or give up on the item.
/// The app's own lock (PIN / Face ID) is closed, see Core_AppLock.swift. The
/// same "authentication required" the framework gets for a signed-out
/// extension: Files shows that state in place of the content and stops asking
/// until the app reports the unlock (signalErrorResolved, in the app's
/// DosyaFilesProvider module).
func appLockedError() -> Error {
  NSFileProviderError(.notAuthenticated, userInfo: [
    NSLocalizedDescriptionKey: String(localized: "dosya.dev is locked. Open the dosya.dev app and unlock it."),
  ])
}

/// Throws while the app's lock is closed. Called where an operation starts.
func requireAppUnlocked() throws {
  if AppLock.isLocked() { throw appLockedError() }
}

func providerError(_ error: Error) -> Error {
  if error is CancellationError { return CocoaError(.userCancelled) }
  let ns = error as NSError
  if ns.domain == NSFileProviderErrorDomain || ns.domain == NSCocoaErrorDomain { return error }
  if let failure = error as? DosyaAPIFailure {
    switch failure {
    case .notSignedIn:
      return NSFileProviderError(.notAuthenticated, userInfo: [NSLocalizedDescriptionKey: failure.errorDescription ?? ""])
    case .unreachable: return NSFileProviderError(.serverUnreachable)
    case .notFound: return NSFileProviderError(.noSuchItem)
    }
  }
  if error is RefreshLock.Timeout { return NSFileProviderError(.serverUnreachable) }
  guard let api = error as? APIError else { return NSFileProviderError(.serverUnreachable) }
  switch api.status {
  case 401: return NSFileProviderError(.notAuthenticated)
  case 403:
    let code: CocoaError.Code = api.method == "GET" ? .fileReadNoPermission : .fileWriteNoPermission
    return CocoaError(code, userInfo: [NSLocalizedDescriptionKey: api.message])
  case 404: return NSFileProviderError(.noSuchItem)
  case 409 where api.isNameCollision: return NSFileProviderError(.filenameCollision)
  case 429, 500...599: return NSFileProviderError(.serverUnreachable)
  default:
    if api.message.localizedCaseInsensitiveContains("storage") {
      return NSFileProviderError(.insufficientQuota)
    }
    return NSFileProviderError(.cannotSynchronize, userInfo: [NSLocalizedDescriptionKey: api.message])
  }
}
