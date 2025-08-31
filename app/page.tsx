"use client"

import { useMemo, useRef, useState } from "react"
import Papa from "papaparse"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import JSZip from "jszip"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Badge } from "@/components/ui/badge"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useToast } from "@/hooks/use-toast"

type RowRecord = Record<string, string>

type ParsedData = {
  headers: string[]
  rows: RowRecord[]
}

const REQUIRED_EMAIL_HEADERS = ["mails", "mail", "email", "emails"]

function findEmailHeader(headers: string[]) {
  const lower = headers.map((h) => h.toLowerCase().trim())
  const idx = lower.findIndex((h) => REQUIRED_EMAIL_HEADERS.includes(h))
  return idx >= 0 ? headers[idx] : null
}

function normalizeVarName(name: string) {
  return name.trim().replace(/\s+/g, "_")
}

function renderWithVariables(template: string, row: RowRecord) {
  // Replace {{var}} tokens with row values
  return template.replace(/\{\{\s*([^}]+)\s*\}\}/g, (_, key) => {
    const k = key.trim()
    return row[k] ?? row[normalizeVarName(k)] ?? ""
  })
}

function toPlainTextFromMarkdown(md: string) {
  // Minimal fallback: strip markdown syntax to keep content legible
  return md
    .replace(/`{3}[\s\S]*?`{3}/g, "") // code blocks
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/#+\s/g, "")
    .replace(/\[([^\]]+)\]$$([^)]+)$$/g, "$1 ($2)") // fixed
    .replace(/>\s?/g, "")
}

export default function Page() {
  const { toast } = useToast()

  // Step 1: Credentials (used by the Python script; we do NOT send from the browser)
  const [senderEmail, setSenderEmail] = useState("")
  const [senderName, setSenderName] = useState("")

  // Step 2: CSV
  const [parsed, setParsed] = useState<ParsedData | null>(null)
  const [emailHeader, setEmailHeader] = useState<string | null>(null)
  const [activeVars, setActiveVars] = useState<string[]>([])

  // Constants state for global key=value pairs applied to every row
  type ConstantKV = { id: string; key: string; value: string }
  const [constants, setConstants] = useState<ConstantKV[]>([])
  const [newConstKey, setNewConstKey] = useState("")
  const [newConstVal, setNewConstVal] = useState("")

  // Step 3: Draft
  const [subjectTmpl, setSubjectTmpl] = useState("Hello {{name}}")
  const [bodyMarkdown, setBodyMarkdown] = useState<string>(
    [
      "Dear {{name}},",
      "",
      "I hope you are doing well.",
      "",
      "I wanted to reach out and share some details tailored for you.",
      "",
      "Best regards,",
      "{{senderName}}",
    ].join("\n"),
  )

  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const headersWithoutEmail = useMemo(() => {
    if (!parsed?.headers) return []
    return parsed.headers.filter((h) => h !== emailHeader)
  }, [parsed, emailHeader])

  const examplePreviews = useMemo(() => {
    if (!parsed || parsed.rows.length === 0) return []
    const rows = parsed.rows.slice(0, 3) // first 3 previews
    return rows.map((row) => {
      // Merge constants into row
      const constObj = constants.reduce<RowRecord>((acc, c) => {
        if (c.key?.trim()) acc[c.key] = c.value ?? ""
        return acc
      }, {})
      const enriched: RowRecord = {
        ...row,
        ...constObj,
        senderName: senderName || "Your Name",
      }
      const subject = renderWithVariables(subjectTmpl, enriched)
      const bodyMd = renderWithVariables(bodyMarkdown, enriched)
      const plain = toPlainTextFromMarkdown(bodyMd)
      return { subject, bodyMd, plain }
    })
  }, [parsed, subjectTmpl, bodyMarkdown, senderName, constants])

  function onCSVSelected(file: File) {
    Papa.parse<RowRecord>(file, {
      header: true,
      skipEmptyLines: true,
      complete: (res) => {
        const rows = (res.data || []) as RowRecord[]
        const headers = (res.meta.fields || []).filter(Boolean) as string[]
        if (!headers.length) {
          toast({ title: "Invalid CSV", description: "No headers found.", variant: "destructive" })
          return
        }
        const foundEmailHeader = findEmailHeader(headers)
        if (!foundEmailHeader) {
          toast({
            title: "Required 'mails' column missing",
            description: "Your CSV must include a column named mails/mail/email/emails.",
            variant: "destructive",
          })
          return
        }
        setParsed({ headers, rows })
        setEmailHeader(foundEmailHeader)
        // Default active variables: all non-email columns
        const initialVars = headers.filter((h) => h !== foundEmailHeader)
        setActiveVars(initialVars)
        toast({ title: "CSV parsed", description: `${rows.length} rows loaded.` })
      },
      error: () => {
        toast({ title: "Parse failed", description: "Unable to parse CSV.", variant: "destructive" })
      },
    })
  }

  function toggleVar(v: string) {
    setActiveVars((prev) => (prev.includes(v) ? prev.filter((x) => x !== v) : [...prev, v]))
  }

  function insertToken(token: string) {
    const cursor = document.activeElement as HTMLTextAreaElement | null
    if (cursor && cursor.tagName === "TEXTAREA") {
      const ta = cursor as HTMLTextAreaElement
      const start = ta.selectionStart
      const end = ta.selectionEnd
      const value = ta.value
      const newValue = value.slice(0, start) + token + value.slice(end)
      if (ta.id === "subject") {
        setSubjectTmpl(newValue)
      } else {
        setBodyMarkdown(newValue)
      }
      // Restore cursor
      setTimeout(() => {
        ta.selectionStart = ta.selectionEnd = start + token.length
        ta.focus()
      }, 0)
      return
    }
    // default add to body
    setBodyMarkdown((prev) => prev + token)
  }

  // Helpers for constants
  function addConstant() {
    const k = newConstKey.trim()
    if (!k) {
      toast({ title: "Key required", description: "Constant key cannot be empty.", variant: "destructive" })
      return
    }
    const exists = constants.some((c) => c.key.trim().toLowerCase() === k.toLowerCase())
    if (exists) {
      toast({ title: "Duplicate key", description: "A constant with this key already exists.", variant: "destructive" })
      return
    }
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    setConstants((prev) => [...prev, { id, key: k, value: newConstVal }])
    setNewConstKey("")
    setNewConstVal("")
  }

  function removeConstant(id: string) {
    setConstants((prev) => prev.filter((c) => c.id !== id))
  }

  async function downloadSendPackage() {
    if (!parsed || !emailHeader) {
      toast({ title: "Missing data", description: "Upload a CSV first.", variant: "destructive" })
      return
    }
    if (!senderEmail) {
      toast({ title: "Sender email required", description: "Add your Gmail address.", variant: "destructive" })
      return
    }

    // Include constants as columns so Python script can replace their tokens
    const constantHeaders = constants.map((c) => c.key).filter(Boolean)
    function unique(arr: string[]) {
      return Array.from(new Set(arr))
    }
    const outHeaders = unique([emailHeader, ...activeVars, ...constantHeaders])

    const outRows = parsed.rows.map((r) => {
      const obj: RowRecord = {}
      // email + active CSV vars
      obj[emailHeader] = (r[emailHeader] ?? "").toString()
      activeVars.forEach((h) => (obj[h] = (r[h] ?? "").toString()))
      // constants
      constants.forEach((c) => {
        if (c.key?.trim()) obj[c.key] = c.value ?? ""
      })
      return obj
    })
    const recipientsCsv = Papa.unparse({ fields: outHeaders, data: outRows })

    const zip = new JSZip()
    zip.file("recipients.csv", recipientsCsv)
    zip.file("subject.txt", subjectTmpl)
    zip.file("template.md", bodyMarkdown)

    // Pre-generate HTML from markdown with variable placeholders intact
    // We keep {{var}} tokens for Python to replace per row
    const templateHtml = `<!doctype html>
<html>
  <head><meta charset="utf-8" /></head>
  <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #111;">
${bodyMarkdown
  // Very basic markdown to HTML for headings and lists; Python script will send this as HTML
  // Users can rely on Gmail's basic HTML support.
  .replace(/^###\s(.+)$/gm, "<h3>$1</h3>")
  .replace(/^##\s(.+)$/gm, "<h2>$1</h2>")
  .replace(/^#\s(.+)$/gm, "<h1>$1</h1>")
  .replace(/^-\s(.+)$/gm, "<li>$1</li>")
  .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
  .replace(/\*([^*]+)\*/g, "<em>$1</em>")
  .replace(/\n{2,}/g, "<br/><br/>")}
  </body>
</html>`
    zip.file("template.html", templateHtml)

    const readme = [
      "# Send Package",
      "",
      "Files:",
      "- recipients.csv: your target list. Must contain the email column originally detected (mails/mail/email/emails).",
      "- subject.txt: subject template with {{variable}} placeholders.",
      "- template.html: HTML body template with {{variable}} placeholders.",
      "- template.md: Original Markdown body for reference.",
      "- send_emails.py: Python script to send via Gmail SMTP using an App Password.",
      "",
      "Usage:",
      "1) Create a Gmail App Password (Google Account -> Security -> App passwords).",
      "2) Run: python send_emails.py",
      "3) Enter your Gmail address and app password when prompted.",
      "4) The script will personalize and send each email, pausing briefly to avoid spam flags.",
      "",
      "Security: Do not share your app password. This process runs locally on your machine.",
    ].join("\n")
    zip.file("README.txt", readme)

    // Include Python script
    zip.file("send_emails.py", PY_SENDER_SCRIPT)

    const blob = await zip.generateAsync({ type: "blob" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = "send-package.zip"
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)

    toast({ title: "Package ready", description: "Downloaded send-package.zip." })
  }

  return (
    <main className="mx-auto max-w-4xl p-4 md:p-8">
      <header className="mb-6 md:mb-8">
        <h1 className="text-2xl md:text-3xl font-semibold text-balance">Cold Email Sender</h1>
        <p className="text-muted-foreground mt-2">
          Upload a CSV with a mails column, pick variables, draft with Markdown and placeholders, preview, then download
          a ready-to-run Python send package. No backend required.
        </p>
      </header>

      <Card>
        <CardHeader>
          <CardTitle>Campaign Builder</CardTitle>
          <CardDescription>step-by-step setup</CardDescription>
        </CardHeader>
        <CardContent>
          <Tabs defaultValue="credentials" className="w-full">
            <TabsList className="grid grid-cols-2 md:grid-cols-6">
              <TabsTrigger value="credentials">Credentials</TabsTrigger>
              <TabsTrigger value="csv">CSV</TabsTrigger>
              <TabsTrigger value="vars">Variables</TabsTrigger>
              <TabsTrigger value="draft">Draft</TabsTrigger>
              <TabsTrigger value="preview">Preview</TabsTrigger>
              <TabsTrigger value="export">Export</TabsTrigger>
            </TabsList>

            <TabsContent value="credentials">
              <section className="mt-4 flex flex-col gap-4">
                <div className="grid md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="senderEmail">Gmail address</Label>
                    <Input
                      id="senderEmail"
                      type="email"
                      placeholder="you@gmail.com"
                      value={senderEmail}
                      onChange={(e) => setSenderEmail(e.target.value)}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="senderName">Sender name</Label>
                    <Input
                      id="senderName"
                      placeholder="Your Name"
                      value={senderName}
                      onChange={(e) => setSenderName(e.target.value)}
                    />
                  </div>
                </div>
                <div className="rounded-md border p-3 text-sm">
                  <p className="font-medium mb-1">About passwords and sending</p>
                  <ul className="list-disc pl-5 space-y-1 text-muted-foreground">
                    <li>This site does not send emails directly. Browsers cannot safely use SMTP.</li>
                    <li>We will generate a Python script that you run locally with your Gmail App Password.</li>
                    <li>Never share your app password. Delete it after sending if desired.</li>
                  </ul>
                </div>
              </section>
            </TabsContent>

            <TabsContent value="csv">
              <section className="mt-4 space-y-4">
                <div className="space-y-2">
                  <Label>Upload CSV</Label>
                  <div className="flex items-center gap-2">
                    <Input
                      ref={fileInputRef}
                      type="file"
                      accept=".csv"
                      onChange={(e) => {
                        const file = e.target.files?.[0]
                        if (file) onCSVSelected(file)
                      }}
                    />
                    <Button variant="secondary" onClick={() => fileInputRef.current?.click()}>
                      Browse
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Must include a mails/mail/email/emails column. First row must be headers.
                  </p>
                </div>

                {parsed && (
                  <div className="rounded-md border p-3">
                    <p className="text-sm">
                      Detected <span className="font-medium">{parsed.rows.length}</span> rows and{" "}
                      <span className="font-medium">{parsed.headers.length}</span> columns.
                    </p>
                    <div className="mt-2 text-sm">
                      Email column: <Badge variant="outline">{emailHeader}</Badge>
                    </div>
                  </div>
                )}
              </section>
            </TabsContent>

            <TabsContent value="vars">
              <section className="mt-4 space-y-3">
                {!parsed ? (
                  <p className="text-sm text-muted-foreground">Upload a CSV first.</p>
                ) : (
                  <>
                    <p className="text-sm">Select which columns to expose as variables.</p>
                    <div className="flex flex-wrap gap-2">
                      {headersWithoutEmail.map((h) => {
                        const on = activeVars.includes(h)
                        return (
                          <button
                            key={h}
                            className={cn(
                              "rounded-full border px-3 py-1 text-sm",
                              on ? "bg-primary text-primary-foreground" : "hover:bg-muted",
                            )}
                            onClick={() => toggleVar(h)}
                            type="button"
                            aria-pressed={on}
                          >
                            {h}
                          </button>
                        )
                      })}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {"Tip: Use tokens like "}
                      {"{{ name }}"}
                      {" in your subject/body. Tokens match your column headers exactly. We also add "}
                      {"{{ senderName }}"}
                      {" and any constants you define below."}
                    </div>

                    <div className="mt-4 space-y-2">
                      <Label>Constants (key=value for every recipient)</Label>
                      <div className="flex flex-col gap-2">
                        <div className="flex flex-col md:flex-row gap-2">
                          <Input
                            placeholder="Key (e.g., year)"
                            value={newConstKey}
                            onChange={(e) => setNewConstKey(e.target.value)}
                          />
                          <Input
                            placeholder="Value (e.g., 3rd)"
                            value={newConstVal}
                            onChange={(e) => setNewConstVal(e.target.value)}
                          />
                          <Button type="button" onClick={addConstant}>
                            Add
                          </Button>
                        </div>

                        {constants.length > 0 && (
                          <div className="rounded-md border p-3">
                            <div className="grid gap-2">
                              {constants.map((c, idx) => (
                                <div key={c.id} className="grid grid-cols-1 md:grid-cols-3 gap-2 items-center">
                                  <Input
                                    aria-label={`Constant key ${idx + 1}`}
                                    value={c.key}
                                    onChange={(e) =>
                                      setConstants((prev) =>
                                        prev.map((x) => (x.id === c.id ? { ...x, key: e.target.value } : x)),
                                      )
                                    }
                                  />
                                  <Input
                                    aria-label={`Constant value ${idx + 1}`}
                                    value={c.value}
                                    onChange={(e) =>
                                      setConstants((prev) =>
                                        prev.map((x) => (x.id === c.id ? { ...x, value: e.target.value } : x)),
                                      )
                                    }
                                  />
                                  <div className="flex gap-2">
                                    <Button type="button" variant="outline" onClick={() => removeConstant(c.id)}>
                                      Remove
                                    </Button>
                                    <div className="text-xs text-muted-foreground self-center">
                                      {"Token: "}
                                      {`{{${normalizeVarName(c.key || "")}}}`}
                                    </div>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </section>
            </TabsContent>

            <TabsContent value="draft">
              <section className="mt-4 grid md:grid-cols-2 gap-6">
                <div className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="subject">Subject (supports placeholders)</Label>
                    <Input
                      id="subject"
                      placeholder="Subject with {{name}}"
                      value={subjectTmpl}
                      onChange={(e) => setSubjectTmpl(e.target.value)}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="body">Body (Markdown + placeholders)</Label>
                    <Textarea
                      id="body"
                      rows={14}
                      value={bodyMarkdown}
                      onChange={(e) => setBodyMarkdown(e.target.value)}
                    />
                  </div>
                  {parsed && (activeVars.length > 0 || constants.length > 0) && (
                    <div className="space-y-2">
                      <Label>Insert variable</Label>
                      <div className="flex flex-wrap gap-2">
                        {/* Include senderName + CSV vars + constants */}
                        {["senderName", ...activeVars, ...constants.map((c) => c.key).filter(Boolean)].map((v) => {
                          const token = `{{${normalizeVarName(v)}}}`
                          return (
                            <Button
                              key={v}
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => insertToken(token)}
                            >
                              {token}
                            </Button>
                          )
                        })}
                      </div>
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <Label>Live preview</Label>
                  <Card className="overflow-hidden">
                    <CardHeader className="pb-2">
                      <CardTitle className="text-base">Preview (Row 1)</CardTitle>
                      <CardDescription>Subject + Markdown render</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-2">
                      {!examplePreviews.length ? (
                        <p className="text-sm text-muted-foreground">Upload CSV to see preview.</p>
                      ) : (
                        <>
                          <div className="font-medium">{examplePreviews[0].subject}</div>
                          <div className="prose max-w-none text-sm">
                            <ReactMarkdown remarkPlugins={[remarkGfm]}>{examplePreviews[0].bodyMd}</ReactMarkdown>
                          </div>
                        </>
                      )}
                    </CardContent>
                  </Card>
                </div>
              </section>
            </TabsContent>

            <TabsContent value="preview">
              <section className="mt-4 grid gap-4">
                {!examplePreviews.length ? (
                  <p className="text-sm text-muted-foreground">Nothing to preview yet.</p>
                ) : (
                  examplePreviews.map((p, i) => (
                    <Card key={i}>
                      <CardHeader className="pb-2">
                        <CardTitle className="text-base">Row {i + 1} preview</CardTitle>
                        <CardDescription>{p.subject}</CardDescription>
                      </CardHeader>
                      <CardContent className="prose max-w-none text-sm">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>{p.bodyMd}</ReactMarkdown>
                      </CardContent>
                    </Card>
                  ))
                )}
              </section>
            </TabsContent>

            <TabsContent value="export">
              <section className="mt-4 space-y-4">
                <div className="rounded-md border p-3 text-sm">
                  <p className="font-medium mb-1">Export and send</p>
                  <ul className="list-disc pl-5 space-y-1 text-muted-foreground">
                    <li>
                      Download a ZIP containing recipients.csv, subject.txt, template.html/md, and send_emails.py.
                    </li>
                    <li>Run the Python script locally and enter your Gmail and App Password when prompted.</li>
                    <li>The script personalizes each email and sends with small delays.</li>
                  </ul>
                </div>
                <Button onClick={downloadSendPackage} className="w-full md:w-auto">
                  Download send-package.zip
                </Button>
              </section>
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>
    </main>
  )
}

const PY_SENDER_SCRIPT = `#!/usr/bin/env python3
# Simple Gmail SMTP bulk sender - no external dependencies
# Reads recipients.csv, subject.txt, template.html (with {{variables}})
# Prompts for Gmail email and App Password at runtime.
# Use responsibly and comply with email laws and sender limits.

import csv
import os
import random
import smtplib
import sys
import time
import re
from getpass import getpass
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText

RECIPIENTS_FILE = "recipients.csv"
SUBJECT_FILE = "subject.txt"
TEMPLATE_HTML_FILE = "template.html"
TEMPLATE_MD_FILE = "template.md"  # optional, for reference

def read_file(path):
    with open(path, "r", encoding="utf-8") as f:
        return f.read()

def replace_tokens(text, mapping):
    def repl(m):
        key = m.group(1).strip()
        return str(mapping.get(key, mapping.get(key.replace(" ", "_"), "")))
    return re.sub(r"\\{\\{\\s*([^}]+)\\s*\\}\\}", repl, text)

def html_to_text(html):
    # fallback plain text from HTML
    text = re.sub(r"<br\\s*/?>", "\\n\\n", html)
    text = re.sub(r"<[^>]+>", "", text)
    return text

def main():
    if not os.path.exists(RECIPIENTS_FILE):
        print(f"❌ Missing {RECIPIENTS_FILE}")
        sys.exit(1)
    if not os.path.exists(SUBJECT_FILE):
        print(f"❌ Missing {SUBJECT_FILE}")
        sys.exit(1)
    if not os.path.exists(TEMPLATE_HTML_FILE):
        print(f"❌ Missing {TEMPLATE_HTML_FILE}")
        sys.exit(1)

    sender_email = input("Your Gmail address: ").strip()
    sender_name = input("Your display name (optional): ").strip()
    app_password = getpass("Your Gmail App Password (input hidden): ").strip()

    subject_tmpl = read_file(SUBJECT_FILE)
    template_html = read_file(TEMPLATE_HTML_FILE)

    # Load recipients
    with open(RECIPIENTS_FILE, "r", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        rows = list(reader)
        if not rows:
            print("❌ No rows in recipients.csv")
            sys.exit(1)
        # try to find email column
        headers = [h for h in reader.fieldnames or []]
        email_header = None
        for h in headers:
            if h and h.lower().strip() in ["mails","mail","email","emails"]:
                email_header = h
                break
        if not email_header:
            print("❌ recipients.csv must contain mails/mail/email/emails column")
            sys.exit(1)

    print(f"📧 Preparing to send {len(rows)} emails from {sender_email}")
    print("-" * 60)

    try:
        server = smtplib.SMTP("smtp.gmail.com", 587)
        server.ehlo()
        server.starttls()
        server.login(sender_email, app_password)
    except Exception as e:
        print(f"❌ SMTP login failed: {e}")
        sys.exit(1)

    success = 0
    failed = 0

    for i, row in enumerate(rows, start=1):
        try:
            recipient = (row.get(email_header) or "").strip()
            if not recipient:
                print(f"[{i}] ⚠️  Skipping: missing recipient email")
                failed += 1
                continue

            mapping = dict(row)
            # optional: pass-through of senderName token
            if "senderName" not in mapping and sender_name:
                mapping["senderName"] = sender_name

            subject = replace_tokens(subject_tmpl, mapping)
            html_body = replace_tokens(template_html, mapping)
            text_body = html_to_text(html_body)

            msg = MIMEMultipart("alternative")
            msg["From"] = f"{sender_name} <{sender_email}>" if sender_name else sender_email
            msg["To"] = recipient
            msg["Subject"] = subject

            part1 = MIMEText(text_body, "plain")
            part2 = MIMEText(html_body, "html")

            msg.attach(part1)
            msg.attach(part2)

            server.sendmail(sender_email, recipient, msg.as_string())
            success += 1
            print(f"[{i}] ✅ Sent to {recipient}")

            # Polite delay
            time.sleep(random.uniform(2.0, 4.0))

        except Exception as e:
            failed += 1
            print(f"[{i}] ❌ Failed: {e}")

    try:
        server.quit()
    except:
        pass

    print("-" * 60)
    print("📊 Summary")
    print(f"✅ Success: {success}")
    print(f"❌ Failed: {failed}")
    print(f"📈 Success rate: { (success/(success+failed)*100) if (success+failed) else 0:.1f}%")

if __name__ == "__main__":
    main()
`
