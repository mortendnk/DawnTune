package io.github.mortendnk.dawntune.usb

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File

/**
 * Gleiche Vektoren wie die TS-Allowlist (tests/vectors/allowlist.json, tests/vectors/dawn-pro-2.json).
 * Pfad über die Systemeigenschaft `dawntune.vectors` (android/app/build.gradle).
 */
class DawnAllowlistTest {
    private val dir = File(System.getProperty("dawntune.vectors") ?: "../../tests/vectors")
    private fun json(name: String) = JSONObject(File(dir, name).readText())
    private fun bytes(hex: String) = hex.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }.map { it.toInt(16).toByte() }.toByteArray()

    @Test fun `alle erlaubten Frames passieren`() {
        val a = json("allowlist.json").getJSONArray("allowed")
        assertTrue(a.length() > 40)
        for (i in 0 until a.length()) {
            val h = a.getString(i)
            try { DawnAllowlist.requireSendable(0x4B, bytes(h)) } catch (e: IllegalArgumentException) { fail("abgelehnt: $h (${e.message})") }
        }
    }

    @Test fun `alle verbotenen Frames werden abgelehnt`() {
        val f = json("allowlist.json").getJSONArray("forbidden")
        assertTrue(f.length() > 30)
        for (i in 0 until f.length()) {
            val o = f.getJSONObject(i)
            try {
                DawnAllowlist.requireSendable(o.getInt("reportId"), bytes(o.getString("hex")))
                fail("durchgelassen: ${o.getString("why")} ${o.getString("hex")}")
            } catch (e: DawnAllowlist.ForbiddenFrame) {
                // erwartet
            }
        }
    }

    @Test fun `Hub-Write-Cfg byte-genau gerahmt (Report-ID vorne, 64 Byte)`() {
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
