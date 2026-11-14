package io.github.mortendnk.dawntune.usb

/**
 * Zweite Sicherung vor jedem USB-Output (die erste ist src/core/allowlist.ts). Gleiche Regeln, gleiche Testvektoren
 * (tests/vectors/allowlist.json). Payload ohne Report-ID, ungepolstert oder mit Null-Padding.
 *
 * Erlaubt:
 *   Reads  80 0F 00 | 80 09 18 00 i 00 | 80 03 | 80 23 00 | 80 0C
 *   Writes 01 0F 01 {07|09} | 01 09 21 00 i 00 00 <20> f f q q g g T 00 B (00) | 01 0A 04 00 00 FF FF
 *          01 23 02 lo hi (-128..0 dB) | 01 03 02 lo hi (-18..0 dB) | 01 01 00
 * Namentlich gesperrt: 01 05 (Flash löschen), 01 FF (Firmware), 01 17 (Flash-Reset), 01 04 (Offset-Save), Report 0x54.
 */
object DawnAllowlist {
    const val REPORT_ID = 0x4B
    const val PAYLOAD_BYTES = 63
    private const val READ = 0x80
    private const val WRITE = 0x01
    private val WRITABLE_BANKS = setOf(7, 9)

    class ForbiddenFrame(message: String) : IllegalArgumentException("Frame gesperrt: $message")

    private fun fail(msg: String): Nothing = throw ForbiddenFrame(msg)
    private fun u(p: ByteArray, i: Int): Int = if (i < p.size) p[i].toInt() and 0xFF else 0
    private fun u16(p: ByteArray, i: Int): Int = u(p, i) or (u(p, i + 1) shl 8)
    private fun s16(p: ByteArray, i: Int): Int = u16(p, i).toShort().toInt()
    private fun onlyPaddingAfter(p: ByteArray, len: Int): Boolean = (len until p.size).all { p[it].toInt() == 0 }
    private fun exact(p: ByteArray, expected: IntArray): Boolean =
        expected.indices.all { u(p, it) == expected[it] } && onlyPaddingAfter(p, expected.size)

    fun requireSendable(reportId: Int, payload: ByteArray) {
        if (reportId == 0x54) fail("Report 0x54 wird nie gesendet")
        if (reportId != REPORT_ID) fail("Report-ID 0x%02x ist nicht 0x4B".format(reportId))
        if (payload.size < 2 || payload.size > PAYLOAD_BYTES) fail("Payload-Länge ${payload.size}")
        val op = u(payload, 0)
        val cmd = u(payload, 1)
        if (op == READ) {
            when (cmd) {
                0x0F -> if (!exact(payload, intArrayOf(READ, 0x0F, 0x00))) fail("unbekannter Index-Read")
                0x09 -> if (!(u(payload, 2) == 0x18 && u(payload, 3) == 0 && u(payload, 4) < 8 && onlyPaddingAfter(payload, 5))) fail("unbekannter Band-Read")
                0x03, 0x23, 0x0C -> if (!onlyPaddingAfter(payload, 2)) fail("unbekannter Read 0x%02x".format(cmd))
                else -> fail("Read 0x%02x wird von der App nicht gesendet".format(cmd))
            }
            return
        }
        if (op != WRITE) fail("erstes Byte 0x%02x ist weder Read (0x80) noch Write (0x01)".format(op))
        when (cmd) {
            0x05 -> fail("01 05 ist Flash löschen")
            0xFF -> fail("01 FF ist der Firmware-Upgrade-Einstieg")
            0x17 -> fail("01 17 ist der Flash-Reset")
            0x04 -> fail("01 04 ist der Offset-Save")
            0x09 -> {
                if (u(payload, 2) != 0x21 || u(payload, 3) != 0 || u(payload, 5) != 0 || u(payload, 6) != 0) fail("unbekannter Band-Write-Header")
                if (u(payload, 4) >= 8) fail("Bandindex ${u(payload, 4)}")
                val type = u(payload, 33)
                if (type !in 1..5) fail("Filtertyp $type")
                if (u(payload, 34) != 0) fail("Byte 34 ≠ 0")
                if (u(payload, 35) !in WRITABLE_BANKS) fail("Bank-Tag ${u(payload, 35)}")
                if (!onlyPaddingAfter(payload, 36)) fail("Daten nach dem Bank-Tag")
                val f = u16(payload, 27)
                val q = u16(payload, 29)
                val g = s16(payload, 31)
                if (f !in 20..20000) fail("Frequenz $f Hz")
                if (q !in 26..2560) fail("Q-Register $q")
                if (g !in (-18 * 256)..(12 * 256)) fail("Gain-Register $g")
                if ((type == 4 || type == 5) && g != 0) fail("LP/HP mit Gain ≠ 0")
            }
            0x0A -> if (!exact(payload, intArrayOf(WRITE, 0x0A, 0x04, 0x00, 0x00, 0xFF, 0xFF))) fail("unbekannter Commit")
            0x23 -> {
                if (u(payload, 2) != 2 || !onlyPaddingAfter(payload, 5)) fail("unbekannter Pre-Gain-Write")
                if (s16(payload, 3) !in (-128 * 256)..0) fail("Pre-Gain ${s16(payload, 3) / 256.0} dB")
            }
            0x03 -> {
                if (u(payload, 2) != 2 || !onlyPaddingAfter(payload, 5)) fail("unbekannter Global-Gain-Write")
                if (s16(payload, 3) !in (-18 * 256)..0) fail("Global Gain ${s16(payload, 3) / 256.0} dB")
            }
            0x0F -> {
                if (u(payload, 2) != 1 || !onlyPaddingAfter(payload, 4)) fail("unbekannter Index-Write")
                if (u(payload, 3) !in WRITABLE_BANKS) fail("Index-Switch auf ${u(payload, 3)}")
            }
            0x01 -> if (!exact(payload, intArrayOf(WRITE, 0x01, 0x00))) fail("unbekannter Save (nur 01 01 00 erlaubt)")
            else -> fail("Write 0x%02x wird von der App nicht gesendet".format(cmd))
        }
    }

    /** Prüft und füllt auf 64 Byte mit Report-ID vorne auf (Format für Interrupt-OUT und SET_REPORT). */
    fun guardAndFrame(reportId: Int, payload: ByteArray): ByteArray {
        requireSendable(reportId, payload)
        val out = ByteArray(PAYLOAD_BYTES + 1)
        out[0] = reportId.toByte()
        payload.copyInto(out, 1)
        return out
    }
}
