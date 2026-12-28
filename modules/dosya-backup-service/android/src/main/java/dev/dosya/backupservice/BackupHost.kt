package dev.dosya.backupservice

import android.content.Context
import android.util.Log
import androidx.work.WorkInfo
import androidx.work.WorkManager
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import expo.modules.apploader.AppLoaderProvider
import expo.modules.apploader.HeadlessAppLoader
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The JS host for one worker run, loaded inside this process with the loader
 * expo-task-manager uses. No service is started: Android stops a plain started
 * service a minute after the app leaves the screen, even while a job runs.
 *
 * Only a host this class loaded is destroyed again, and the loader itself
 * leaves it alone once an activity has taken it over.
 */
internal class BackupHost(private val context: Context) {
  /**
   * Our own loader key, not the package name expo-task-manager uses. With that
   * one, an expo task finishing during our window would destroy our host.
   */
  private val loaderKey = "${context.packageName}:backup"

  private var loadedHere = false
  private var jsContext: ReactContext? = null
  private var jsTaskId: Int? = null

  /**
   * Returns once a JS host is up. May not return at all when the bundle fails
   * to load, so the caller bounds it.
   */
  suspend fun start() {
    val host = reactHost() ?: throw IllegalStateException("no React host")
    val running = host.currentReactContext
    if (running == null) load(host)
    // A host that was already starting reports its context before it can take calls.
    while (host.currentReactContext?.hasActiveReactInstance() != true) delay(POLL_MS)
    host.currentReactContext?.let { startJsTask(it) }
  }

  suspend fun stop() {
    withContext(Dispatchers.Main) { finishJsTask() }
    if (!loadedHere) return
    loadedHere = false
    if (inUseElsewhere()) {
      Log.i(TAG, "host left running: another task uses it")
      return
    }
    val loader = loader() ?: return
    if (!loader.invalidateApp(loaderKey)) return
    // The host is destroyed asynchronously. Waiting keeps the next run from
    // taking one that is about to go.
    withTimeoutOrNull(DESTROY_WAIT_MS) {
      while (loader.isRunning(loaderKey)) delay(POLL_MS)
      while (reactHost()?.currentReactContext != null) delay(POLL_MS)
    }
  }

  private suspend fun load(host: ReactHost) {
    val loader = loader() ?: throw IllegalStateException("no headless app loader")
    if (loader.isRunning(loaderKey)) {
      // The record of a host that was left running and has since been destroyed.
      // With it in place the loader would not start a new one.
      loader.invalidateApp(loaderKey)
      while (loader.isRunning(loaderKey)) delay(POLL_MS)
      if (host.currentReactContext != null) return
    }
    val loaded = CompletableDeferred<Boolean>()
    loadedHere = true
    withContext(Dispatchers.Main) {
      loader.loadApp(
        context,
        HeadlessAppLoader.Params(loaderKey, context.packageName),
        { loaded.complete(true) },
        { success -> loaded.complete(success == true) },
      )
    }
    if (!loaded.await()) throw IllegalStateException("headless app did not load")
  }

  /**
   * React Native runs JS timers only while an activity is resumed or a
   * headless JS task is active. Without one every setTimeout in the window
   * (deadlines, retries, polling) would never fire. JS registers [JS_TASK] as
   * a task that does nothing; it is finished here when the window ends.
   */
  private suspend fun startJsTask(js: ReactContext) = withContext(Dispatchers.Main) {
    try {
      val config = HeadlessJsTaskConfig(JS_TASK, Arguments.createMap(), JS_TASK_TIMEOUT_MS, true)
      jsTaskId = HeadlessJsTaskContext.getInstance(js).startTask(config)
      jsContext = js
    } catch (t: Throwable) {
      Log.w(TAG, "headless task not started: JS timers will not fire", t)
    }
  }

  private fun finishJsTask() {
    val js = jsContext
    val id = jsTaskId
    jsContext = null
    jsTaskId = null
    if (js == null || id == null) return
    try {
      HeadlessJsTaskContext.getInstance(js).finishTask(id)
    } catch (t: Throwable) {
      Log.w(TAG, "headless task not finished", t)
    }
  }

  /** A headless JS task (Personas) or an expo background task (offline files) began on our host. */
  private suspend fun inUseElsewhere(): Boolean {
    val js = reactHost()?.currentReactContext ?: return false
    if (withContext(Dispatchers.Main) { HeadlessJsTaskContext.getInstance(js).hasActiveTasks() }) return true
    return withContext(Dispatchers.IO) {
      try {
        WorkManager.getInstance(context).getWorkInfosForUniqueWork(EXPO_WORK).get()
          .any { it.state == WorkInfo.State.RUNNING }
      } catch (e: Exception) {
        Log.w(TAG, "expo worker state unknown", e)
        false
      }
    }
  }

  private fun reactHost(): ReactHost? = reactHost(context)

  private fun loader(): HeadlessAppLoader? = AppLoaderProvider.getLoader(LOADER, context)

  companion object {
    private fun reactHost(context: Context): ReactHost? = (context as? ReactApplication)?.reactHost

    /** A JS host exists in the process, whoever loaded it. */
    fun isUp(context: Context): Boolean = reactHost(context)?.currentReactContext != null

    private const val TAG = "DosyaBackupWork"
    private const val LOADER = "react-native-headless"

    /** Registered in JS with AppRegistry.registerHeadlessTask. */
    const val JS_TASK = "DosyaBackupWindow"

    /** BackgroundTaskScheduler.WORKER_IDENTIFIER in expo-background-task. */
    private const val EXPO_WORK = "EXPO_BACKGROUND_WORKER"

    /** A backstop behind [stop]: past the longest run. */
    private const val JS_TASK_TIMEOUT_MS = 10 * 60_000L
    private const val DESTROY_WAIT_MS = 5_000L
    private const val POLL_MS = 100L
  }
}
