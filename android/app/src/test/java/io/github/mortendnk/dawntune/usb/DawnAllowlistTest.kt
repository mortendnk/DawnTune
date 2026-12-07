package io.github.mortendnk.dawntune.usb

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File

/**
 * Same vectors as the TS allowlist (tests/vectors/allowlist.json, tests/vectors/dawn-pro-2.json).
 * Path via the system property `dawntune.vectors` (android/app/build.gradle).
 */
class DawnAllowlistTest {
    private val dir = File(System.getProperty("dawntune.vectors") ?: "../../tests/vectors")
    private fun json(name: String) = JSONObject(File(dir, name).readText())
    private fun bytes(hex: String) = hex.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }.map { it.toInt(16).toByte() }.toByteArray()

    @Test fun `all allowed frames pass`() {
        val a = json("allowlist.json").getJSONArray("allowed")
        assertTrue(a.length() > 40)
        for (i in 0 until a.length()) {
            val h = a.getString(i)
            try { DawnAllowlist.requireSendable(0x4B, bytes(h)) } catch (e: IllegalArgumentException) { fail("rejected: $h (${e.message})") }
        }
    }

    @Test fun `all forbidden frames are rejected`() {
        val f = json("allowlist.json").getJSONArray("forbidden")
        assertTrue(f.length() > 30)
        for (i in 0 until f.length()) {
            val o = f.getJSONObject(i)
            try {
                DawnAllowlist.requireSendable(o.getInt("reportId"), bytes(o.getString("hex")))
                fail("let through: ${o.getString("why")} ${o.getString("hex")}")
            } catch (e: DawnAllowlist.ForbiddenFrame) {
                // expected
            }
        }
    }

    @Test fun `hub write cfg framed byte-exact (report ID in front, 64 bytes)`() {
        val hub = json("dawn-pro-2.json").getJSONArray("hubWriteCfg")
        for (i in 0 until hub.length()) {
            val p = bytes(hub.getString(i))
            val frame = DawnAllowlist.guardAndFrame(0x4B, p)
            assertEquals(64, frame.size)
            assertEquals(0x4B, frame[0].toInt() and 0xFF)
            for (k in p.indices) assertEquals(p[k], frame[k + 1])
            for (k in p.size + 1 until 64) assertEquals(0.toByte(), frame[k])
        }
    }
}
