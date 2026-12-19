// Quick check of the campaign file reader: npx tsx scripts/test-campaign-import.ts
import ExcelJS from "exceljs"
import { parseCompanyFile } from "../lib/campaigns/import"

let fails = 0
function check(name: string, ok: boolean, extra?: unknown) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === undefined ? "" : "  " + JSON.stringify(extra)}`)
  if (!ok) fails++
}

async function main() {
  const csv = [
    "Company Name,Email,Phone Number,Contact",
    "Acme Propane LLC,SALES@acme.com,(214) 370-8737,Bob Smith",
    "No Phone Co,info@nophone.com,,",
    "Bad Both,notanemail,12345,",
    ",x@y.com,2143708737,",
    "Phone Only Inc,,972-555-0100,",
    "",
  ].join("\n")
  const a = await parseCompanyFile(Buffer.from(csv), "list.csv")
  check("csv: no error", a.error === null, a.error)
  check("csv: 3 usable rows", a.rows.length === 3, a.rows)
  check("csv: phone to E.164", a.rows[0]?.phoneE164 === "+12143708737", a.rows[0])
  check("csv: email lowercased", a.rows[0]?.email === "sales@acme.com", a.rows[0])
  check("csv: contact kept", a.rows[0]?.contact === "Bob Smith")
  check("csv: email-only row kept without phone", a.rows[1]?.phoneE164 === null && a.rows[1]?.email === "info@nophone.com", a.rows[1])
  check("csv: 2 invalid (bad both, missing company)", a.invalid.length === 2, a.invalid)

  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet("Sheet1")
  ws.addRow(["Business Name", "Email Address", "Phone"])
  ws.addRow(["Excel Gas Co", { text: "gas@excel.com", hyperlink: "mailto:gas@excel.com" }, 2143708737])
  ws.addRow(["Second Co", "two@excel.com", "+1 972 555 0100"])
  const buf = Buffer.from(await wb.xlsx.writeBuffer())
  const b = await parseCompanyFile(buf, "list.xlsx")
  check("xlsx: no error", b.error === null, b.error)
  check("xlsx: 2 rows", b.rows.length === 2, b)
  check("xlsx: hyperlink email and numeric phone read", b.rows[0]?.email === "gas@excel.com" && b.rows[0]?.phoneE164 === "+12143708737", b.rows[0])

  const c = await parseCompanyFile(Buffer.from("foo,bar\n1,2"), "x.csv")
  check("missing headers gives an error", !!c.error, c)
  const d = await parseCompanyFile(Buffer.from("x"), "x.pdf")
  check("wrong file type gives an error", !!d.error, d)

  console.log(fails ? `\n${fails} FAILED` : "\nall passed")
  process.exit(fails ? 1 : 0)
}
main()
