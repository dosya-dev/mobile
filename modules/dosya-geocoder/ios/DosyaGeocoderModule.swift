import CoreLocation
import ExpoModulesCore

/// Place names for the Map list (src/map/places.ts).
///
/// CLGeocoder turns a coordinate saved inside a photo into a city and a
/// country. It never reads where the phone is, so it needs no location
/// permission and the app still never asks for one. JS treats this module as
/// optional: without it (Expo Go, an older build) the list groups by day.
public class DosyaGeocoderModule: Module {
  public func definition() -> ModuleDefinition {
    Name("DosyaGeocoder")

    /// An empty dictionary means "no place here" (the open sea); a thrown
    /// error (offline, throttled) means "ask again later".
    AsyncFunction("reverseGeocode") { (latitude: Double, longitude: Double, localeTag: String?) async throws -> [String: String] in
      let geocoder = CLGeocoder()
      let location = CLLocation(latitude: latitude, longitude: longitude)
      let locale = localeTag.map { Locale(identifier: $0) }
      do {
        let placemarks = try await geocoder.reverseGeocodeLocation(location, preferredLocale: locale)
        guard let p = placemarks.first else { return [:] }
        var out: [String: String] = [:]
        if let v = p.locality { out["city"] = v }
        if let v = p.subAdministrativeArea { out["subregion"] = v }
        if let v = p.administrativeArea { out["region"] = v }
        if let v = p.country { out["country"] = v }
        if let v = p.isoCountryCode { out["isoCountryCode"] = v }
        return out
      } catch let error as CLError where error.code == .geocodeFoundNoResult {
        return [:]
      }
    }
  }
}
