package dev.dosya.backupservice

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OutcomesTest {
  @Test fun `reads every failure as the app does`() {
    val vectors = JSONObject(appSource("src/backup/testing/outcomeVectors.json")).getJSONArray("vectors")
    assertTrue(vectors.length() >= 35)
    for (i in 0 until vectors.length()) {
      val v = vectors.getJSONObject(i)
      val want = v.getJSONObject("want")
      fun text(key: String) = if (v.has(key)) v.getString(key) else null
      val got = Outcomes.classify(
        Source.valueOf(v.getString("source").uppercase()), text("code"), if (v.has("status")) v.getInt("status") else null,
        text("message"), if (v.has("retryAfterS")) v.getDouble("retryAfterS") else null,
      )
      val hold = if (want.has("holdMs")) want.getLong("holdMs") else null
      assertEquals("$v", Outcome(Verdict.valueOf(want.getString("verdict").uppercase()), want.getString("reason"), hold), got)
    }
  }

  @Test fun `only a refusal of the workspace stops its other files`() {
    // What the server says of a full account names no limit: the code does.
    val full = "You've used 10 GB of 10 GB across all your workspaces. Empty the trash to free up space, or upgrade your plan for more storage."
    assertTrue(Outcomes.blocksWorkspace("quota", full))
    assertTrue(Outcomes.blocksWorkspace("quota_exceeded", full))
    assertTrue(Outcomes.blocksWorkspace(null, "You have reached your Storage Limit"))
    assertTrue(Outcomes.blocksWorkspace(null, "Not a member of this workspace"))
    assertFalse(Outcomes.blocksWorkspace("file_too_large", "File too large"))
    assertFalse(Outcomes.blocksWorkspace("forbidden_type", "This file type is not allowed"))
    assertFalse(Outcomes.blocksWorkspace(null, null))
  }

  @Test fun `the lists are the app's`() {
    val app = appSource("src/backup/transport/outcomes.ts")
    val api = appSource("src/upload/controller.ts")
    fun list(name: String): List<String> {
      val body = Regex("export const $name = \\[(.*?)] as const", RegexOption.DOT_MATCHES_ALL).find(app)!!.groupValues[1]
      return Regex("\"([^\"]+)\"|([A-Z_]+)(\\.toLowerCase\\(\\))?").findAll(body).map { m ->
        m.groupValues[1].ifEmpty { Regex("const ${m.groupValues[2]} = \"([^\"]+)\"").find(app)!!.groupValues[1].lowercase() }
      }.toList()
    }
    assertEquals(list("FATAL_CODES"), Outcomes.FATAL_CODES)
    assertEquals(list("WORKSPACE_CODES"), Outcomes.BLOCK_CODES)
    assertEquals(list("FATAL_PATTERNS"), Outcomes.FATAL_PATTERNS)
    assertEquals(list("PLATFORM_ERROR_PATTERNS"), Outcomes.PLATFORM_PATTERNS)
    val markers = Regex("FATAL_MARKERS = \\[(.*?)] as const", RegexOption.DOT_MATCHES_ALL).find(api)!!.groupValues[1]
    val texts = Regex("\\[\"([^\"]+)\"").findAll(markers).map { it.groupValues[1] }.toList()
    assertEquals(3, texts.size)
    texts.forEach { assertTrue(it, Outcomes.blocksWorkspace(null, it)) }
  }
}
