/** the view whose license is used: Street View or Satellite View */
export type MapsViewType = 'sv' | 'sat'

/** where the view was loaded from: the maps provider and its kind of API */
export type MapsLicenseSource = {
    provider: 'google' | 'apple'
    licenseType: 'native' | 'js'
}
