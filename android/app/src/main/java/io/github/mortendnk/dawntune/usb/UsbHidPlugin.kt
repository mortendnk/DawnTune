package io.github.mortendnk.dawntune.usb

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbEndpoint
import android.hardware.usb.UsbInterface
import android.hardware.usb.UsbManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.core.content.ContextCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * USB-HID-Transport für den Moondrop Dawn Pro 2 (35D8:011D), nach Contour (`usb/HidTransport.kt`, Apache-2.0):
 * HID-Interface 0 mit `claimInterface(force = true)`, Output über den Interrupt-OUT-Endpoint oder SET_REPORT
 * (`controlTransfer(0x21, 0x09, (0x02 shl 8) or 0x4B, iface, buf64, 64, 1000)`), Input vom Interrupt-IN-Endpoint.
 * Das Protokoll (Frames, Request/Reply, Pacing) bleibt im gemeinsamen TypeScript-Code; hier nur Transport und eine
 * zweite Allowlist ([DawnAllowlist]) vor jedem Output.
 *
 * Events an JS: `report` {reportId, data (hex, ohne Report-ID)}, `attached`, `detached`, `closed`.
 */
@CapacitorPlugin(name = "UsbHid")
class UsbHidPlugin : Plugin() {
    companion object {
        const val VID = 0x35D8
        const val PID = 0x011D
        private const val ACTION_PERMISSION = "io.github.mortendnk.dawntune.USB_PERMISSION"
        private const val TIMEOUT_MS = 1000
    }

    private val usb: UsbManager get() = context.getSystemService(Context.USB_SERVICE) as UsbManager
    /** Schützt Öffnen, Senden und Schließen gegeneinander (Plugin-Thread vs. Main-Thread bei Pause/Detach). */
    private val lock = Any()
    @Volatile private var device: UsbDevice? = null
    @Volatile private var conn: UsbDeviceConnection? = null
    @Volatile private var intf: UsbInterface? = null
    @Volatile private var epIn: UsbEndpoint? = null
    @Volatile private var epOut: UsbEndpoint? = null
    /** Nummer der aktuellen Sitzung; `close` mit einer alten Nummer schließt keine neuere Sitzung. */
    @Volatile private var sessionId = 0
    @Volatile private var running = false
    private var reader: Thread? = null
    private var pendingOpen: PluginCall? = null
    private var reopenOnResume = false
    /** Zeitpunkt des letzten Output-Reports (Ruheerkennung vor dem Freigeben bei App-Pause). */
    @Volatile private var lastSendAt = 0L
    private val main = Handler(Looper.getMainLooper())
    private var pauseRelease: Runnable? = null

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context, intent: Intent) {
            val dev = intentDevice(intent)
            when (intent.action) {
                ACTION_PERMISSION -> {
                    val call = pendingOpen ?: return
                    pendingOpen = null
                    val granted = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false)
                    if (granted && dev != null) openDevice(dev, call) else call.reject("USB-Berechtigung verweigert")
                }
                UsbManager.ACTION_USB_DEVICE_DETACHED -> if (dev != null && isDawn(dev)) {
                    val sid = sessionId
                    if (dev.deviceName == device?.deviceName) closeInternal()
                    notifyListeners("detached", JSObject().put("deviceName", dev.deviceName).put("session", sid))
                }
            }
        }
    }

    override fun load() {
        val filter = IntentFilter().apply {
            addAction(ACTION_PERMISSION)
            addAction(UsbManager.ACTION_USB_DEVICE_DETACHED)
        }
        ContextCompat.registerReceiver(context, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
    }

    override fun handleOnDestroy() {
        closeInternal()
        runCatching { context.unregisterReceiver(receiver) }
    }

    /** USB_DEVICE_ATTACHED, während die App läuft (singleTask). */
    override fun handleOnNewIntent(intent: Intent) {
        if (intent.action == UsbManager.ACTION_USB_DEVICE_ATTACHED) {
            intentDevice(intent)?.takeIf { isDawn(it) }?.let { notifyListeners("attached", describe(it)) }
        }
    }

    /**
     * Im Hintergrund das Interface freigeben, damit die Lautstärketasten (Report 0x03) wieder beim System landen –
     * aber erst nach 1,5 s ohne Output, damit eine laufende Schreibsequenz samt Read-back nie abgeschnitten wird
     * (spätestens nach 10 s).
     */
    override fun handleOnPause() {
        if (conn == null) return
        val started = SystemClock.elapsedRealtime()
        val task = object : Runnable {
            override fun run() {
                if (conn == null) return
                val now = SystemClock.elapsedRealtime()
                val closedSession = synchronized(lock) {
                    // unter dem Lock erneut prüfen: kein Senden darf gerade laufen oder eben begonnen haben
                    if (SystemClock.elapsedRealtime() - lastSendAt < 1500 && now - started < 10_000) null
                    else { val sid = sessionId; closeLocked(); sid }
                }
                if (closedSession == null) { main.postDelayed(this, 250); return }
                pauseRelease = null
                reopenOnResume = true
                notifyListeners("closed", JSObject().put("reason", "pause").put("session", closedSession))
            }
        }
        pauseRelease = task
        main.postDelayed(task, 250)
    }

    override fun handleOnResume() {
        pauseRelease?.let { main.removeCallbacks(it) }
        pauseRelease = null
        if (reopenOnResume) {
            reopenOnResume = false
            usb.deviceList.values.firstOrNull { isDawn(it) }?.let { notifyListeners("attached", describe(it)) }
        }
    }

    private fun intentDevice(intent: Intent): UsbDevice? =
        if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(UsbManager.EXTRA_DEVICE, UsbDevice::class.java)
        else @Suppress("DEPRECATION") intent.getParcelableExtra(UsbManager.EXTRA_DEVICE)

    private fun isDawn(d: UsbDevice) = d.vendorId == VID && d.productId == PID

    private fun describe(d: UsbDevice): JSObject = JSObject().apply {
        put("deviceName", d.deviceName)
        put("vendorId", d.vendorId)
        put("productId", d.productId)
        put("productName", runCatching { d.productName }.getOrNull() ?: "")
        put("hasPermission", usb.hasPermission(d))
        val ifs = JSArray()
        for (i in 0 until d.interfaceCount) {
            val f = d.getInterface(i)
            val eps = (0 until f.endpointCount).joinToString(", ") { k ->
                val e = f.getEndpoint(k)
                "%s 0x%02x %s %dB".format(if (e.direction == UsbConstants.USB_DIR_IN) "IN" else "OUT", e.address,
                    if (e.type == UsbConstants.USB_ENDPOINT_XFER_INT) "INT" else "T${e.type}", e.maxPacketSize)
            }
            ifs.put("Interface ${f.id} alt ${f.alternateSetting} Klasse ${f.interfaceClass} | $eps")
        }
        put("interfaces", ifs)
    }

    @PluginMethod
    fun list(call: PluginCall) {
        val arr = JSArray()
        usb.deviceList.values.filter { it.vendorId == VID }.forEach { arr.put(describe(it)) }
        call.resolve(JSObject().put("devices", arr))
    }

    @PluginMethod
    fun open(call: PluginCall) {
        val name = call.getString("deviceName")
        val dev = usb.deviceList.values.firstOrNull { isDawn(it) && (name == null || it.deviceName == name) }
            ?: return call.reject("Kein Dawn Pro 2 (35D8:011D) angeschlossen")
        if (usb.hasPermission(dev)) return openDevice(dev, call)
        pendingOpen?.reject("abgelöst")
        pendingOpen = call
        val intent = Intent(ACTION_PERMISSION).setPackage(context.packageName)
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
        usb.requestPermission(dev, PendingIntent.getBroadcast(context, 0, intent, flags))
    }

    private fun openDevice(dev: UsbDevice, call: PluginCall) = synchronized(lock) { openDeviceLocked(dev, call) }

    private fun openDeviceLocked(dev: UsbDevice, call: PluginCall) {
        closeLocked()
        val hids = (0 until dev.interfaceCount).map { dev.getInterface(it) }
            .filter { it.interfaceClass == UsbConstants.USB_CLASS_HID && it.alternateSetting == 0 }
        val target = hids.firstOrNull { it.id == 0 } ?: hids.firstOrNull() ?: return call.reject("Kein HID-Interface")
        var inEp: UsbEndpoint? = null
        var outEp: UsbEndpoint? = null
        for (i in 0 until target.endpointCount) {
            val ep = target.getEndpoint(i)
            if (ep.type != UsbConstants.USB_ENDPOINT_XFER_INT) continue
            if (ep.direction == UsbConstants.USB_DIR_IN) inEp = inEp ?: ep else outEp = outEp ?: ep
        }
        if (inEp == null) return call.reject("HID-Interface ${target.id} ohne Interrupt-IN")
        val c = usb.openDevice(dev) ?: return call.reject("openDevice fehlgeschlagen (Berechtigung?)")
        if (!c.claimInterface(target, true)) {
            c.close()
            return call.reject("claimInterface(${target.id}) fehlgeschlagen")
        }
        device = dev; conn = c; intf = target; epIn = inEp; epOut = outEp
        sessionId++
        startReader()
        call.resolve(describe(dev).apply {
            put("session", sessionId)
            put("interface", target.id)
            put("output", if (outEp != null) "interrupt OUT 0x%02x".format(outEp.address) else "SET_REPORT")
        })
    }

    private fun startReader() {
        val c = conn ?: return
        val ep = epIn ?: return
        running = true
        reader = Thread({
            val buf = ByteArray(maxOf(64, ep.maxPacketSize))
            while (running) {
                val n = c.bulkTransfer(ep, buf, buf.size, 250)
                if (!running) break
                if (n <= 0) continue
                val id = buf[0].toInt() and 0xFF
                val hex = StringBuilder(n * 3)
                for (i in 1 until n) { if (i > 1) hex.append(' '); hex.append("%02x".format(buf[i].toInt() and 0xFF)) }
                notifyListeners("report", JSObject().put("reportId", id).put("data", hex.toString()))
            }
        }, "DawnTune-USB-IN").apply { isDaemon = true; start() }
    }

    @PluginMethod
    fun send(call: PluginCall) {
        val reportId = call.getInt("reportId") ?: return call.reject("reportId fehlt")
        val hex = call.getString("data") ?: return call.reject("data fehlt")
        val payload = try {
            hex.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }.map { it.toInt(16).toByte() }.toByteArray()
        } catch (e: NumberFormatException) {
            return call.reject("data ist kein Hex")
        }
        val frame = try {
            DawnAllowlist.guardAndFrame(reportId, payload)
        } catch (e: IllegalArgumentException) {
            return call.reject(e.message ?: "Frame gesperrt")
        }
        val n = synchronized(lock) {
            val c = conn ?: return call.reject("Nicht geöffnet")
            lastSendAt = SystemClock.elapsedRealtime()
            val out = epOut
            if (out != null) c.bulkTransfer(out, frame, frame.size, TIMEOUT_MS)
            else c.controlTransfer(0x21, 0x09, (0x02 shl 8) or reportId, intf?.id ?: 0, frame, frame.size, TIMEOUT_MS)
        }
        if (n != frame.size) return call.reject("Output-Report fehlgeschlagen ($n von ${frame.size} Byte)")
        call.resolve()
    }

    @PluginMethod
    fun close(call: PluginCall) {
        val sid = call.getInt("session")
        synchronized(lock) { if (sid == null || sid == sessionId) closeLocked() }
        call.resolve()
    }

    private fun closeInternal() = synchronized(lock) { closeLocked() }

    private fun closeLocked() {
        running = false
        reader?.let { runCatching { it.join(400) } }
        reader = null
        val c = conn
        conn = null
        if (c != null) {
            intf?.let { runCatching { c.releaseInterface(it) } }
            c.close()
        }
        intf = null; epIn = null; epOut = null; device = null
    }
}
