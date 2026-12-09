function returnsNamespaced() {
  return SpreadsheetApp.getActiveSpreadsheet()
}
function returnsDeeplyNamespaced() {
  return UrlFetchApp.fetch("https://example.com")
}
function takesNamespaced(sheet: GoogleAppsScript.Spreadsheet.Sheet) {
  return sheet.getName()
}
function returnsNamespacedArray() {
  return SpreadsheetApp.getActiveSpreadsheet().getSheets()
}
function returnsNamespacedUnion(): GoogleAppsScript.Spreadsheet.Sheet | null {
  return null
}
