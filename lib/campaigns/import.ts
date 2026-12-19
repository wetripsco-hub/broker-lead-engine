// Reads a list of companies (CSV or Excel) for a campaign. Only three things are needed per
// row: company name, phone and email. No MC or DOT number.

import { parse } from "csv-parse/sync"
import ExcelJS from "exceljs"
import { toE164 } from "@/lib/phone"
import { EMAIL_RE, normaliseEmail } from "@/lib/recruiter/csv"

export const IMPORT_MAX_BYTES = 5 * 1024 * 1024
export const IMPORT_MAX_ROWS = 20000

export interface ImportRow {
  line: number
  company: string
  /** As written in the file (kept for display); phoneE164 is what is dialled and matched on. */
  phone: string | null
  phoneE164: string | null
  email: string | null
  contact: string | null
}

export interface ParsedImport {
  rows: ImportRow[]
  invalid: Array<{ line: number; company: string; reason: string }>
  error: string | null
}

const COMPANY = ["company", "company name", "company_name", "companyname", "name", "business", "business name", "legal name", "organization", "organisation", "broker", "broker name"]
const EMAIL = ["email", "e-mail", "email address", "email_address", "company email", "business email", "mail"]
const PHONE = ["phone", "phone number", "phone_number", "telephone", "tel", "mobile", "cell", "company phone", "company number", "contact number", "number"]
const CONTACT = ["contact", "contact name", "contact_name", "contact person", "owner", "owner name", "person"]

function cellText(v: unknown): string {
  if (v == null) return ""
  if (typeof v === "string") return v.trim()
  if (typeof v === "number" || typeof v === "boolean") return String(v)
  if (v instanceof Date) return v.toISOString()
  if (typeof v === "object") {
    const o = v as Record<string, unknown>
    if (Array.isArray(o.richText)) return o.richText.map((r) => String((r as { text?: unknown }).text ?? "")).join("").trim()
    if ("result" in o) return cellText(o.result)
    if ("text" in o) return cellText(o.text)
  }
  return String(v).trim()
}

async function readRecords(buf: Buffer, filename: string): Promise<string[][]> {
  if (/\.xlsx$/i.test(filename)) {
    const wb = new ExcelJS.Workbook()
    // exceljs' type wants its own Buffer flavour; the bytes are the same.
    await wb.xlsx.load(buf as unknown as ArrayBuffer)
    const ws = wb.worksheets[0]
    if (!ws) return []
    const out: string[][] = []
    ws.eachRow({ includeEmpty: false }, (row) => {
      const cells: string[] = []
      for (let c = 1; c <= row.cellCount; c++) cells.push(cellText(row.getCell(c).value))
      out.push(cells)
    })
    return out
  }
  return parse(buf.toString("utf8").replace(/^﻿/, ""), {
    relax_column_count: true,
    skip_empty_lines: true,
    trim: true,
    bom: true,
  }) as string[][]
}

export async function parseCompanyFile(buf: Buffer, filename: string): Promise<ParsedImport> {
  const out: ParsedImport = { rows: [], invalid: [], error: null }
  if (!/\.(csv|xlsx)$/i.test(filename)) {
    out.error = "Upload a .csv or .xlsx file (in Excel: Save As, CSV)."
    return out
  }
  let records: string[][]
  try {
    records = await readRecords(buf, filename)
  } catch (e) {
    out.error = `Could not read the file: ${e instanceof Error ? e.message : String(e)}`
    return out
  }
  if (records.length < 2) {
    out.error = "The file has no rows."
    return out
  }
  if (records.length - 1 > IMPORT_MAX_ROWS) {
    out.error = `Too many rows (max ${IMPORT_MAX_ROWS}). Split the file.`
    return out
  }

  const headers = records[0].map((h) => h.trim().toLowerCase())
  const find = (names: string[]) => headers.findIndex((h) => names.includes(h))
  const companyCol = find(COMPANY)
  const emailCol = find(EMAIL)
  const phoneCol = find(PHONE)
  const contactCol = find(CONTACT)
  if (companyCol < 0) {
    out.error = 'No company column found. The first row must have headers like: company name, email, phone'
    return out
  }
  if (emailCol < 0 && phoneCol < 0) {
    out.error = 'No phone or email column found. The first row must have headers like: company name, email, phone'
    return out
  }

  records.slice(1).forEach((rec, i) => {
    const line = i + 2
    const company = (rec[companyCol] ?? "").replace(/\s+/g, " ").trim().slice(0, 200)
    const phoneRaw = phoneCol >= 0 ? (rec[phoneCol] ?? "").trim() : ""
    const emailRaw = emailCol >= 0 ? normaliseEmail(rec[emailCol] ?? "") : ""
    const contact = contactCol >= 0 ? (rec[contactCol] ?? "").replace(/\s+/g, " ").trim().slice(0, 120) || null : null

    if (!company && !phoneRaw && !emailRaw) return // blank line
    if (!company) return void out.invalid.push({ line, company: "", reason: "Company name missing" })

    const phoneE164 = toE164(phoneRaw)
    const email = emailRaw && EMAIL_RE.test(emailRaw) && emailRaw.length <= 254 ? emailRaw : null
    if (!phoneE164 && !email) {
      return void out.invalid.push({ line, company, reason: phoneRaw || emailRaw ? "Phone and email are not valid" : "No phone or email" })
    }
    out.rows.push({ line, company, phone: phoneE164 ? phoneRaw : null, phoneE164, email, contact })
  })
  return out
}
