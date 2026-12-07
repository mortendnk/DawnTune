package io.github.mortendnk.dawntune.usb

/**
 * Second safeguard before every USB output (the first is src/core/allowlist.ts). Same rules, same test vectors
 * (tests/vectors/allowlist.json). Payload without report ID, unpadded or zero-padded.
 *
 * Allowed:
 *   Reads  80 0F 00 | 80 09 18 00 i 00 | 80 03 | 80 23 00 | 80 0C
 *   Writes 01 0F 01 {07|09} | 01 09 21 00 i 00 00 <20> f f q q g g T 00 B (00) | 01 0A 04 00 00 FF FF
 *          01 23 02 lo hi (-128..0 dB) | 01 03 02 lo hi (-18..0 dB) | 01 01 00
 * Explicitly blocked: 01 05 (flash erase), 01 FF (firmware), 01 17 (flash reset), 01 04 (offset save), report 0x54.
 */
object DawnAllowlist {
    const val REPORT_ID = 0x4B
    const val PAYLOAD_BYTES = 63
    private const val READ = 0x80
    private const val WRITE = 0x01
    private val WRITABLE_BANKS = setOf(7, 9)

    class ForbiddenFrame(message: String) : IllegalArgumentException("Frame blocked: $message")

    private fun fail(msg: String): Nothing = throw ForbiddenFrame(msg)
    private fun u(p: ByteArray, i: Int): Int = if (i < p.size) p[i].toInt() and 0xFF else 0
    private fun u16(p: ByteArray, i: Int): Int = u(p, i) or (u(p, i + 1) shl 8)
    private fun s16(p: ByteArray, i: Int): Int = u16(p, i).toShort().toInt()
    private fun onlyPaddingAfter(p: ByteArray, len: Int): Boolean = (len until p.size).all { p[it].toInt() == 0 }
    private fun exact(p: ByteArray, expected: IntArray): Boolean =
        expected.indices.all { u(p, it) == expected[it] } && onlyPaddingAfter(p, expected.size)

    fun requireSendable(reportId: Int, payload: ByteArray) {
        if (reportId == 0x54) fail("Report 0x54 is never sent")
        if (reportId != REPORT_ID) fail("Report ID 0x%02x is not 0x4B".format(reportId))
        if (payload.size < 2 || payload.size > PAYLOAD_BYTES) fail("payload length ${payload.size}")
        val op = u(payload, 0)
        val cmd = u(payload, 1)
        if (op == READ) {
            when (cmd) {
                0x0F -> if (!exact(payload, intArrayOf(READ, 0x0F, 0x00))) fail("unknown index read")
                0x09 -> if (!(u(payload, 2) == 0x18 && u(payload, 3) == 0 && u(payload, 4) < 8 && onlyPaddingAfter(payload, 5))) fail("unknown band read")
                0x03, 0x23, 0x0C -> if (!onlyPaddingAfter(payload, 2)) fail("unknown read 0x%02x".format(cmd))
                else -> fail("Read 0x%02x is not sent by the app".format(cmd))
            }
            return
        }
        if (op != WRITE) fail("first byte 0x%02x is neither read (0x80) nor write (0x01)".format(op))
        when (cmd) {
            0x05 -> fail("01 05 is the flash erase")
            0xFF -> fail("01 FF is the firmware update entry")
            0x17 -> fail("01 17 is the flash reset")
            0x04 -> fail("01 04 is the offset save")
            0x09 -> {
                if (u(payload, 2) != 0x21 || u(payload, 3) != 0 || u(payload, 5) != 0 || u(payload, 6) != 0) fail("unknown band write header")
                if (u(payload, 4) >= 8) fail("band index ${u(payload, 4)}")
                val type = u(payload, 33)
                if (type !in 1..5) fail("filter type $type")
                if (u(payload, 34) != 0) fail("Byte 34 ≠ 0")
                if (u(payload, 35) !in WRITABLE_BANKS) fail("bank tag ${u(payload, 35)}")
                if (!onlyPaddingAfter(payload, 36)) fail("data after the bank tag")
                val f = u16(payload, 27)
                val q = u16(payload, 29)
                val g = s16(payload, 31)
                if (f !in 20..20000) fail("frequency $f Hz")
                if (q !in 26..2560) fail("Q register $q")
                if (g !in (-18 * 256)..(12 * 256)) fail("gain register $g")
                if ((type == 4 || type == 5) && g != 0) fail("LP/HP with gain ≠ 0")
            }
            0x0A -> if (!exact(payload, intArrayOf(WRITE, 0x0A, 0x04, 0x00, 0x00, 0xFF, 0xFF))) fail("unknown commit")
            0x23 -> {
                if (u(payload, 2) != 2 || !onlyPaddingAfter(payload, 5)) fail("unknown pre-gain write")
                if (s16(payload, 3) !in (-128 * 256)..0) fail("pre-gain ${s16(payload, 3) / 256.0} dB")
            }
            0x03 -> {
                if (u(payload, 2) != 2 || !onlyPaddingAfter(payload, 5)) fail("unknown global gain write")
                if (s16(payload, 3) !in (-18 * 256)..0) fail("global gain ${s16(payload, 3) / 256.0} dB")
            }
            0x0F -> {
                if (u(payload, 2) != 1 || !onlyPaddingAfter(payload, 4)) fail("unknown index write")
                if (u(payload, 3) !in WRITABLE_BANKS) fail("index switch to ${u(payload, 3)}")
            }
            0x01 -> if (!exact(payload, intArrayOf(WRITE, 0x01, 0x00))) fail("unknown save (only 01 01 00 allowed)")
            else -> fail("Write 0x%02x is not sent by the app".format(cmd))
        }
    }

    /** Validates and pads to 64 bytes with the report ID in front (format for interrupt OUT and SET_REPORT). */
    fun guardAndFrame(reportId: Int, payload: ByteArray): ByteArray {
        requireSendable(reportId, payload)
        val out = ByteArray(PAYLOAD_BYTES + 1)
        out[0] = reportId.toByte()
        payload.copyInto(out, 1)
        return out
    }
}
