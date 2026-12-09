// Runs when the files load, so gasRequire() throws unless SpreadsheetApp is mocked.
const ui = SpreadsheetApp.getUi()
function callsService() {
  return UrlFetchApp.fetch("https://example.com")
}
