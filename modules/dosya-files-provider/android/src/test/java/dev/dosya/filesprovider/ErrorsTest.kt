package dev.dosya.filesprovider

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.FileNotFoundException

class ErrorsTest {
  /** Stands in for the device's string resources: the resource name's id, plus any arguments. */
  private val text = Text { id, args -> if (args.isEmpty()) "#$id" else "#$id${args.toList()}" }

  @Test fun `passes results through`() {
    assertEquals(3, Errors.guard(text, pendingIntent = null) { 3 })
  }

  @Test fun `not signed in without an intent is not found with the localized sign-in message`() {
    val e = assertThrows(FileNotFoundException::class.java) { Errors.guard(text, null) { throw NotSignedInException() } }
    assertEquals(text(R.string.files_provider_sign_in), e.message)
  }

  @Test fun `app locked without an intent is not found with the localized unlock message`() {
    val e = assertThrows(FileNotFoundException::class.java) { Errors.guard(text, null) { throw AppLockedException() } }
    assertEquals(text(R.string.files_provider_unlock), e.message)
  }

  @Test fun `a 401 asks to sign in like a missing session`() {
    val e = assertThrows(FileNotFoundException::class.java) { Errors.guard(text, null) { throw ApiException("GET", 401, "no", null) } }
    assertEquals(text(R.string.files_provider_sign_in), e.message)
  }

  @Test fun `404 is not found with the server message, unreachable is not found with the localized message`() {
    val gone = assertThrows(FileNotFoundException::class.java) { Errors.guard(text, null) { throw ApiException("GET", 404, "gone", null) } }
    assertEquals("gone", gone.message)
    val e = assertThrows(FileNotFoundException::class.java) { Errors.guard(text, null) { throw UnreachableException() } }
    assertEquals(text(R.string.files_provider_unreachable), e.message)
  }

  @Test fun `other refusals keep the server message as an illegal state`() {
    val e = assertThrows(IllegalStateException::class.java) { Errors.guard(text, null) { throw ApiException("POST", 403, "Read-only member", null) } }
    assertEquals("Read-only member", e.message)
  }

  @Test fun `an invalid folder name is an illegal argument with the localized rule`() {
    val e = assertThrows(IllegalArgumentException::class.java) { Errors.guard(text, null) { throw InvalidFolderNameException() } }
    assertEquals(text(R.string.files_provider_folder_name_invalid), e.message)
  }

  @Test fun `already mapped exceptions pass unchanged`() {
    assertThrows(UnsupportedOperationException::class.java) { Errors.guard(text, null) { throw UnsupportedOperationException("x") } }
    assertThrows(IllegalArgumentException::class.java) { Errors.guard(text, null) { throw IllegalArgumentException("x") } }
  }

  @Test fun `anything else becomes an illegal state, a taken name with the localized message and the name`() {
    assertThrows(IllegalStateException::class.java) { Errors.guard(text, null) { throw RuntimeException("boom") } }
    val e = assertThrows(IllegalStateException::class.java) { Errors.guard(text, null) { throw NameTakenException("a.txt") } }
    assertEquals(text(R.string.files_provider_name_taken, "a.txt"), e.message)
    assertEquals("#${R.string.files_provider_name_taken}[a.txt]", e.message)
  }

  @Test fun `message gives the upload notice the user's language for our failures and the server's words otherwise`() {
    assertEquals(text(R.string.files_provider_unreachable), Errors.message(text, UnreachableException()))
    assertEquals("Storage limit reached", Errors.message(text, ApiException("POST", 413, "Storage limit reached", null)))
  }
}
