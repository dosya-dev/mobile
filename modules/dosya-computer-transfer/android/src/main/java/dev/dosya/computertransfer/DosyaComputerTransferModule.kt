package dev.dosya.computertransfer

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import android.os.Build
import android.provider.Settings
import android.view.WindowManager
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import org.json.JSONObject
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference
import javax.net.SocketFactory
import kotlin.concurrent.thread
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi

@OptIn(ExperimentalEncodingApi::class)
private fun decode(text: String): ByteArray? =
  runCatching { Base64.UrlSafe.decode(text.padEnd((text.length + 3) / 4 * 4, '=')) }.getOrNull()

class TargetRecord : Record {
  @Field var hosts: List<String> = emptyList()
  @Field var port: Int = 0
  @Field var fingerprint: String = ""
  @Field var token: String = ""

  fun target(): ComputerTarget {
    val pin = decode(fingerprint)
    // The token goes into a header line.
    if (pin?.size != 32 || port !in 1..65535 || hosts.isEmpty() || !Regex("[A-Za-z0-9_-]{16,200}").matches(token)) {
      throw CodedException("bad_code", "bad_code", null)
    }
    return ComputerTarget(hosts, port, pin, token)
  }
}

/**
 * Sends the photo library to a computer on the same network. Same JS surface
 * and the same protocol as ios/DosyaComputerTransferModule.swift.
 */
class DosyaComputerTransferModule : Module() {
  private val running = AtomicReference<TransferRun?>()
  private val page = AtomicReference<PageServer?>()

  private val context: Context get() = appContext.reactContext ?: throw CodedException("failed", "No context", null)

  override fun definition() = ModuleDefinition {
    Name("DosyaComputerTransfer")
    Events("onTransferProgress")

    /** The text of the QR code, or null when the person closed the camera. `_hint` has no place on Google's screen. */
    AsyncFunction("scan") { prefix: String, _: String, promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.reject("failed", "Nothing to present the camera from", null)
        return@AsyncFunction
      }
      val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).enableAutoZoom().build()
      GmsBarcodeScanning.getClient(activity, options).startScan()
        // Another code than ours is passed on, and refused by name in JS.
        .addOnSuccessListener { code -> promise.resolve(code.rawValue ?: prefix) }
        .addOnCanceledListener { promise.resolve(null) }
        // No Play services, or its scanner is still being downloaded.
        .addOnFailureListener { e -> promise.reject("scanner_missing", e.message, e) }
    }

    /** One small question to the computer: /v1/pair or /v1/hello. */
    AsyncFunction("ask") { record: TargetRecord, path: String, body: Map<String, Any?>, timeoutMs: Double, promise: Promise ->
      val target = record.target()
      val ways = waysOut()
      thread(name = "dosya-computer-ask", isDaemon = true) {
        try {
          val answer = ComputerConnection.open(target, ways, timeoutMs.toInt()).use { it.json(path, target.token, JSONObject(body)) }
          promise.resolve(answer.keys().asSequence().associateWith { answer.get(it) })
        } catch (e: TransferError.Refused) {
          promise.reject(e.code, e.code, e)
        } catch (e: Exception) {
          promise.reject("unreachable", "unreachable", e)
        }
      }
    }

    Function("deviceName") {
      Settings.Global.getString(context.contentResolver, "device_name")?.takeIf { it.isNotBlank() } ?: Build.MODEL
    }

    // The second argument is iCloud's, which has no counterpart here.
    AsyncFunction("send") { record: TargetRecord, _: Boolean, promise: Promise ->
      val target = record.target()
      val library = PhoneLibrary(context)
      val run = TransferRun(target.token, library, { ComputerConnection.open(target, waysOut(), it) }) { sendEvent("onTransferProgress", it) }
      go(run, promise)
    }

    // The same for a computer that has only a browser open. PageServer tells how.

    /** Starts to listen for the page with this key. Answers with the address to leave in the room, sealed with it. */
    AsyncFunction("openPage") { key: String ->
      val bytes = decode(key)
      if (bytes?.size != 32) throw CodedException("bad_code", "bad_code", null)
      val server = try { PageServer(bytes) } catch (e: Exception) { throw CodedException("unreachable", "unreachable", e) }
      page.getAndSet(server)?.close()
      server.address()
    }

    AsyncFunction("askPage") { path: String, body: Map<String, Any?>, timeoutMs: Double, promise: Promise ->
      thread(name = "dosya-page-ask", isDaemon = true) {
        try {
          val server = page.get() ?: throw TransferError.Unreachable()
          val line = server.line(timeoutMs.toInt())
          val answer = line.json(path, "", JSONObject(body))
          server.putBack(line)
          promise.resolve(answer.keys().asSequence().associateWith { answer.get(it) })
        } catch (e: Exception) {
          promise.reject("unreachable", "unreachable", e)
        }
      }
    }

    AsyncFunction("sendToPage") { _: Boolean, promise: Promise ->
      val server = page.get() ?: throw CodedException("unreachable", "unreachable", null)
      // A page has four lines: one for the questions, three for the files.
      go(TransferRun("", PhoneLibrary(context), { server.line(it) }, senders = 3, release = { server.putBack(it as PageLine) }) { sendEvent("onTransferProgress", it) }, promise)
    }

    Function("closePage") { page.getAndSet(null)?.close() }

    /** How much there is to send, and small pictures from all through it. */
    AsyncFunction("look") { tiles: Int ->
      val library = PhoneLibrary(context)
      val all = library.all()
      val shown = minOf(tiles.coerceIn(0, 200), all.size)
      val pool = Executors.newFixedThreadPool(4)
      val pictures = try {
        List(shown) { i -> pool.submit(Callable { library.preview(all[(i.toLong() * all.size / shown).toInt()]) }) }
          .map { it.get()?.let { image -> "data:image/jpeg;base64,$image" } ?: "" }
      } finally {
        pool.shutdown()
      }
      mapOf("count" to all.size, "tiles" to pictures)
    }

    Function("cancel") { running.get()?.cancel() }
    OnDestroy {
      running.get()?.cancel()
      page.getAndSet(null)?.close()
    }
  }

  private fun go(run: TransferRun, promise: Promise) {
    if (!running.compareAndSet(null, run)) throw CodedException("busy", "busy", null)
    thread(name = "dosya-computer-run", isDaemon = true) {
      val radio = holdWifi()
      keepScreenOn(true)
      val result = runCatching { run.run() }
      // Before the answer: the next run may start right after it, and wants the screen on.
      keepScreenOn(false)
      runCatching { radio?.release() }
      running.set(null)
      result.fold({ promise.resolve(it) }, { promise.reject("failed", it.message, it) })
    }
  }

  /**
   * Wi-Fi and cable by name, because the phone's usual way out can be mobile
   * data (a Wi-Fi without internet) or a VPN, and neither leads to a computer
   * in the same room. The usual way comes last: with the phone as the hotspot
   * it is the only one.
   */
  private fun waysOut(): List<SocketFactory> {
    val networks = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
    @Suppress("DEPRECATION")
    val near = networks?.allNetworks.orEmpty().filter { network ->
      val can = networks?.getNetworkCapabilities(network)
      can != null && !can.hasTransport(NetworkCapabilities.TRANSPORT_VPN) &&
        (can.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || can.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))
    }
    return near.map { it.socketFactory } + SocketFactory.getDefault()
  }

  /**
   * Keeps the radio from saving power between packets, which costs speed. From
   * Android 14 on, the only lock left is the low latency one, which gives up
   * speed for it: with the screen on, no lock is the better choice there.
   */
  @Suppress("DEPRECATION")
  private fun holdWifi(): WifiManager.WifiLock? = runCatching {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return null
    (context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager)
      .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "dosya:computer-transfer").apply { setReferenceCounted(false); acquire() }
  }.getOrNull()

  /** Android puts an app whose screen is off to sleep, and the transfer with it. */
  private fun keepScreenOn(on: Boolean) {
    val activity = appContext.currentActivity ?: return
    activity.runOnUiThread {
      if (on) activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      else activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }
  }
}
