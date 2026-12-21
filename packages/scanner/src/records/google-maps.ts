import type { ChangeRecord, Matcher } from "../types.ts";

const DEPRECATIONS = "https://developers.google.com/maps/deprecations";
const LEGACY = "https://developers.google.com/maps/legacy";

/** A reference to `google.maps.<path>` where `path` matches, e.g. `new google.maps.Marker(...)` or `instanceof google.maps.Marker`. */
const mapsMember = (path: string): Matcher => ({
  type: "ast",
  rule: { kind: "member_expression", regex: `^google\\.maps\\.${path}$` },
});

/** Loading a Maps JavaScript API library: `importLibrary("x")`, vis.gl's `useMapsLibrary("x")`, or `libraries=x` in a script URL. */
const mapsLibrary = (name: string): Matcher[] => [
  {
    type: "ast",
    rule: {
      kind: "call_expression",
      all: [
        { has: { field: "function", regex: "(^|\\.)(importLibrary|useMapsLibrary)$" } },
        { has: { field: "arguments", has: { kind: "string", regex: `^["'\`]${name}["'\`]$` } } },
      ],
    },
  },
  { type: "string", regex: new RegExp(`maps\\.googleapis\\.com/maps/api/js\\?.*\\blibraries=[^&]*\\b${name}\\b`) },
];

export const googleMaps: ChangeRecord[] = [
  {
    id: "google-maps-heatmap-layer-removed",
    provider: "google-maps",
    target: "google.maps.visualization.HeatmapLayer",
    kind: "removed",
    summary:
      "The Maps JavaScript API Heatmap Layer was deprecated on May 27, 2025 and is unavailable as of May 2026. " +
      "Maps that use it no longer draw the heatmap.",
    migration: "Draw heatmaps with a third-party library such as deck.gl's HeatmapLayer on top of the Google map.",
    sourceUrl: DEPRECATIONS,
    matchers: [mapsMember("visualization\\.HeatmapLayer"), ...mapsLibrary("visualization")],
    verified: true,
  },
  {
    id: "google-maps-drawing-library-removed",
    provider: "google-maps",
    target: "google.maps.drawing (DrawingManager)",
    kind: "removed",
    summary: "The Maps JavaScript API Drawing Library was deprecated in August 2025 and is unavailable as of May 2026.",
    migration: "Switch to an alternative such as Terra Draw, which Google's docs show with the Maps JavaScript API.",
    sourceUrl: DEPRECATIONS,
    matchers: [mapsMember("drawing\\.(DrawingManager|OverlayType)"), ...mapsLibrary("drawing")],
    verified: true,
  },
  {
    id: "google-maps-kml-layer-removed",
    provider: "google-maps",
    target: "google.maps.KmlLayer",
    kind: "removed",
    summary: "KmlLayer in the Maps JavaScript API was deprecated as of April 30, 2026 and is no longer available.",
    migration:
      "Upload the KML as a dataset and style it with data-driven styling, or parse it with a third-party KML library " +
      "and draw it with the Data layer. Google's KML Layer migration guide covers both.",
    sourceUrl: DEPRECATIONS,
    matchers: [mapsMember("KmlLayer")],
    verified: true,
  },
  {
    id: "google-maps-marker-deprecated",
    provider: "google-maps",
    target: "google.maps.Marker",
    kind: "deprecated",
    summary:
      "google.maps.Marker is deprecated as of Maps JavaScript API 3.56 (February 2024). It isn't scheduled for " +
      "removal yet and Google will give 12 months' notice, but only major regressions get fixed.",
    migration:
      "Use `google.maps.marker.AdvancedMarkerElement` (needs a map ID and API 3.53.2+). Custom icons move to the " +
      "`content` option, and `setMap(null)` becomes `marker.map = null`.",
    sourceUrl: "https://developers.google.com/maps/documentation/javascript/advanced-markers/migration",
    matchers: [mapsMember("Marker")],
    verified: true,
  },
  {
    id: "google-maps-legacy-places-and-routes",
    provider: "google-maps",
    target: "PlacesService, Autocomplete, SearchBox, DirectionsService and DistanceMatrixService",
    kind: "deprecated",
    // No effectiveDate: March 1, 2025 is when they became Legacy, not a shutdown. Google hasn't announced one.
    summary:
      "The Maps JavaScript API's Places, Directions and Distance Matrix services became Legacy on March 1, 2025. " +
      "They're feature-frozen and can't be enabled in new Cloud projects; existing projects keep full support until " +
      "Google announces a turn-down with 12 months' notice.",
    migration:
      "Move Places calls to the Place class (`Place.searchByText`, `fetchFields`) and PlaceAutocompleteElement, " +
      "and directions to the Route and RouteMatrix classes, following Google's migration guides.",
    sourceUrl: LEGACY,
    matchers: [
      mapsMember("places\\.(PlacesService|AutocompleteService|Autocomplete|SearchBox)"),
      mapsMember("(DirectionsService|DistanceMatrixService)"),
    ],
    verified: true,
  },
];
