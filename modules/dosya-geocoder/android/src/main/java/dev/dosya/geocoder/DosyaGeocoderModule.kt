package dev.dosya.geocoder

import android.location.Address
import android.location.Geocoder
import android.os.Build
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.IOException
import java.util.Locale

/**
 * Place names for the Map list (src/map/places.ts), same JS surface as
 * ios/DosyaGeocoderModule.swift.
 *
 * android.location.Geocoder needs no permission: it names a coordinate the app
 * already has (from a photo), it never reads where the phone is. Unlike
 * expo-location's reverseGeocodeAsync, which refuses without the location
 * permission, this keeps the app free of any location permission.
 */
class DosyaGeocoderModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("DosyaGeocoder")

    // An empty map means "no place here"; a rejection means "ask again later".
    AsyncFunction("reverseGeocode") { latitude: Double, longitude: Double, localeTag: String?, promise: Promise ->
      val context = appContext.reactContext
      if (context == null || !Geocoder.isPresent()) {
        promise.reject("ERR_NO_GEOCODER", "No geocoder on this device", null)
      } else {
        val locale = localeTag?.let { Locale.forLanguageTag(it) } ?: Locale.getDefault()
        val geocoder = Geocoder(context, locale)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          geocoder.getFromLocation(latitude, longitude, 1, object : Geocoder.GeocodeListener {
            override fun onGeocode(addresses: MutableList<Address>) {
              promise.resolve(toMap(addresses.firstOrNull()))
            }

            override fun onError(errorMessage: String?) {
              promise.reject("ERR_GEOCODE", errorMessage ?: "Geocoding failed", null)
            }
          })
        } else {
          try {
            @Suppress("DEPRECATION")
            val found = geocoder.getFromLocation(latitude, longitude, 1)
            promise.resolve(toMap(found?.firstOrNull()))
          } catch (e: IOException) {
            promise.reject("ERR_GEOCODE", e.message ?: "Geocoding failed", e)
          } catch (e: IllegalArgumentException) {
            promise.reject("ERR_GEOCODE", e.message ?: "Bad coordinate", e)
          }
        }
      }
    }
  }

  private fun toMap(a: Address?): Map<String, String> {
    if (a == null) return emptyMap()
    val out = mutableMapOf<String, String>()
    a.locality?.let { out["city"] = it }
    a.subAdminArea?.let { out["subregion"] = it }
    a.adminArea?.let { out["region"] = it }
    a.countryName?.let { out["country"] = it }
    a.countryCode?.let { out["isoCountryCode"] = it }
    return out
  }
}
