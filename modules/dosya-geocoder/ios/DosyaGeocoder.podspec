Pod::Spec.new do |s|
  s.name           = 'DosyaGeocoder'
  s.version        = '1.0.0'
  s.summary        = 'Place names for photo coordinates through the platform geocoder'
  s.description    = 'Reverse geocodes a coordinate with CLGeocoder so the Map list can group photos by city. Needs no location permission.'
  s.author         = 'dosya.dev'
  s.homepage       = 'https://dosya.dev'
  s.platforms      = { :ios => '15.1' }
  s.source         = { git: '' }
  s.license        = { :type => 'MIT' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = "**/*.swift"
end
