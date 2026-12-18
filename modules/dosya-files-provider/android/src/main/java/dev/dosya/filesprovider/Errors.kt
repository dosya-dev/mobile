package dev.dosya.filesprovider

import android.app.AuthenticationRequiredException
import android.app.PendingIntent
import android.os.Build
import java.io.FileNotFoundException

/**
 * Binder calls may only throw what the framework can parcel back to the
 * caller: FileNotFoundException, IllegalArgumentException, IllegalStateException,
 * UnsupportedOperationException, SecurityException and, on API 26+,
 * AuthenticationRequiredException. Anything else escaping a ContentProvider
 * method kills the app process.
 *
 * dosya's own failures carry no English of their own: their messages are
 * looked up here in the device language (see [message]).
 */
object Errors {
  fun <T> guard(text: Text, pendingIntent: PendingIntent?, block: () -> T): T = try {
    block()
  } catch (e: NotSignedInException) {
    throw signIn(text, e, pendingIntent)
  } catch (e: AppLockedException) {
    // The app's own lock is closed: the same "open the app" affordance.
    throw signIn(text, e, pendingIntent)
  } catch (e: ApiException) {
    when (e.status) {
      401 -> throw signIn(text, NotSignedInException(), pendingIntent)
      404 -> throw FileNotFoundException(e.message)
      else -> throw IllegalStateException(e.message, e)
    }
  } catch (e: UnreachableException) {
    throw FileNotFoundException(message(text, e))
  } catch (e: InvalidFolderNameException) {
    throw IllegalArgumentException(message(text, e), e)
  } catch (e: FileNotFoundException) {
    throw e
  } catch (e: IllegalArgumentException) {
    throw e
  } catch (e: IllegalStateException) {
    throw e
  } catch (e: UnsupportedOperationException) {
    throw e
  } catch (e: SecurityException) {
    throw e
  } catch (e: Throwable) {
    throw IllegalStateException(message(text, e) ?: e.javaClass.simpleName, e)
  }

  /**
   * What to tell the user about [e]: dosya's own failures in the device
   * language, a server refusal in the server's words.
   */
  fun message(text: Text, e: Throwable): String? = when (e) {
    is NotSignedInException -> text(R.string.files_provider_sign_in)
    is AppLockedException -> text(R.string.files_provider_unlock)
    is UnreachableException -> text(R.string.files_provider_unreachable)
    is NameTakenException -> text(R.string.files_provider_name_taken, e.name)
    is InvalidFolderNameException -> text(R.string.files_provider_folder_name_invalid)
    else -> e.message
  }

  private fun signIn(text: Text, cause: Exception, pendingIntent: PendingIntent?): Throwable {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && pendingIntent != null) {
      // The picker shows a "sign in" affordance that launches the app.
      return AuthenticationRequiredException(cause, pendingIntent)
    }
    return FileNotFoundException(message(text, cause))
  }
}
