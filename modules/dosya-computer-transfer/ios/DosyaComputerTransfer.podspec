Pod::Spec.new do |s|
  s.name           = 'DosyaComputerTransfer'
  s.version        = '1.0.0'
  s.summary        = 'Sends photos and videos straight to a computer on the same network'
  s.description    = 'Sends photos and videos straight to a computer on the same network'
  s.author         = 'dosya.dev'
  s.homepage       = 'https://dosya.dev'
  s.platforms      = { :ios => '15.1' }
  s.source         = { git: '' }
  s.license        = { :type => 'MIT' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks     = 'Network', 'Photos', 'Security', 'AVFoundation'
  s.source_files = "**/*.swift"
end
