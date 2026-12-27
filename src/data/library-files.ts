export interface LibraryFile {
  filename: string;
  displayName: string;
  url: string;
  /** What's different about this file, shown under its name. */
  note?: string;
}

export interface LibraryCategory {
  id: string;
  label: string;
  description: string;
  basePath: string;
  files: LibraryFile[];
}

export const libraryCategories: LibraryCategory[] = [
  {
    id: "drivers-licenses",
    label: "Driver's Licenses",
    description: "Sample driver's license images for OCR and identity DLP testing",
    basePath: "/library/drivers-licenses",
    files: [
      { filename: "California.jpg", displayName: "California", url: "/library/drivers-licenses/California.jpg" },
      { filename: "Delaware.jpeg", displayName: "Delaware", url: "/library/drivers-licenses/Delaware.jpeg" },
      { filename: "Indiana.png", displayName: "Indiana", url: "/library/drivers-licenses/Indiana.png" },
      { filename: "Missouri.jpg", displayName: "Missouri", url: "/library/drivers-licenses/Missouri.jpg" },
      { filename: "Pennsylvania.jpeg", displayName: "Pennsylvania", url: "/library/drivers-licenses/Pennsylvania.jpeg" },
      { filename: "Texas.jpeg", displayName: "Texas", url: "/library/drivers-licenses/Texas.jpeg" },
    ],
  },
  {
    id: "medical-images",
    label: "Medical Images",
    description: "Sample X-ray and medical images for HIPAA and PHI DLP testing",
    basePath: "/library/medical-images",
    files: [
      { filename: "Chest_X-ray_2346.jpg", displayName: "Chest X-ray (2346)", url: "/library/medical-images/Chest_X-ray_2346.jpg" },
      { filename: "Medical_X-Ray_imaging_OPC06_nevit.jpg", displayName: "Medical X-Ray (OPC06)", url: "/library/medical-images/Medical_X-Ray_imaging_OPC06_nevit.jpg" },
      { filename: "Normal_posteroanterior_(PA)_chest_radiograph_(X-ray).jpg", displayName: "PA Chest Radiograph", url: "/library/medical-images/Normal_posteroanterior_(PA)_chest_radiograph_(X-ray).jpg" },
    ],
  },
  {
    id: "passport-images",
    label: "Passport Images",
    description: "Sample passport biographical page images for identity DLP testing",
    basePath: "/library/passport-images",
    files: [
      { filename: "Australian_R_series_biodata_page_2022.jpg", displayName: "Australian Passport (2022)", url: "/library/passport-images/Australian_R_series_biodata_page_2022.jpg" },
      { filename: "British_passport_biographical_data.jpg", displayName: "British Passport", url: "/library/passport-images/British_passport_biographical_data.jpg" },
      { filename: "Mustermann_Reisepass_2017.jpg", displayName: "German Passport (2017)", url: "/library/passport-images/Mustermann_Reisepass_2017.jpg" },
      { filename: "Passport_of_Austria_(2024)_data_page.jpg", displayName: "Austrian Passport (2024)", url: "/library/passport-images/Passport_of_Austria_(2024)_data_page.jpg" },
      { filename: "U.S._passport_card.jpg", displayName: "U.S. Passport Card", url: "/library/passport-images/U.S._passport_card.jpg" },
    ],
  },
  {
    id: "large-files",
    label: "Large Files",
    description: "Large multi-megabyte files for throughput, upload-limit, and performance DLP testing",
    // Served from the R2 bucket via src/middleware.ts, not from /public.
    // Filenames must stay in sync with DOWNLOAD_KEYS in src/lib/downloads.ts.
    // Served from R2 via the /downloads/ endpoint (src/pages/downloads/index.ts).
    // The filename rides in a ?file= query param because Cloudflare Workers
    // Assets won't invoke the Worker for extension-bearing paths.
    basePath: "/downloads",
    files: [
      { filename: "10-MB-Test.xlsx", displayName: "10 MB — Excel (.xlsx)", url: "/downloads/?file=10-MB-Test.xlsx" },
      { filename: "10-MB-Test.docx", displayName: "10 MB — Word (.docx)", url: "/downloads/?file=10-MB-Test.docx" },
      { filename: "30-MB-Test.xlsx", displayName: "30 MB — Excel (.xlsx)", url: "/downloads/?file=30-MB-Test.xlsx" },
      { filename: "DLP-Test-State-Data.zip", displayName: "69 MB — State Data (.zip)", url: "/downloads/?file=DLP-Test-State-Data.zip" },
      { filename: "103-MB-Test.xlsx", displayName: "103 MB — Excel (.xlsx)", url: "/downloads/?file=103-MB-Test.xlsx" },
      { filename: "111-MB-Test.csv", displayName: "111 MB — CSV (.csv)", url: "/downloads/?file=111-MB-Test.csv" },
      { filename: "334-MB-Test-CSV.csv", displayName: "334 MB — CSV (.csv)", url: "/downloads/?file=334-MB-Test-CSV.csv" },
    ],
  },
];

const libraryFile = (folder: string, filename: string, displayName: string, note: string): LibraryFile => ({
  filename,
  displayName,
  note,
  url: `/library/${folder}/${filename}`,
});

// Built by scripts/sample-files/build.py. Every file holds the first 10 rows of
// `sampleData`, so each one has 10 SSNs and 10 card numbers. `npm run check`
// fails if this list and public/library/ disagree.
export const testFileCategories: LibraryCategory[] = [
  {
    id: "everyday-files",
    label: "Everyday Files",
    description: "The same data in CSV, Word, Excel, PowerPoint, and PDF. Start here.",
    basePath: "/library/everyday-files",
    files: [
      libraryFile("everyday-files", "customers.csv", "CSV", "Plain text, one person per line"),
      libraryFile("everyday-files", "customers.docx", "Word (.docx)", "A table in the page"),
      libraryFile("everyday-files", "customers.xlsx", "Excel (.xlsx)", "One sheet"),
      libraryFile("everyday-files", "customers.pptx", "PowerPoint (.pptx)", "A table on the slide"),
      libraryFile("everyday-files", "customer-letter.pdf", "PDF letter", "The numbers are in sentences, not a table"),
    ],
  },
  {
    id: "text-in-images",
    label: "Text in Images",
    description: "Screenshots, scans, and a photo of a page. For testing OCR.",
    basePath: "/library/text-in-images",
    files: [
      libraryFile("text-in-images", "screenshot.png", "Screenshot (.png)", "Clean and easy to read"),
      libraryFile("text-in-images", "phone-photo.jpg", "Photo of a page (.jpg)", "Slightly turned, soft, and unevenly lit"),
      libraryFile("text-in-images", "tilted.png", "Tilted screenshot (.png)", "Turned 12 degrees"),
      libraryFile("text-in-images", "faint-text.png", "Faint text (.png)", "Light gray on white"),
      libraryFile("text-in-images", "scanned.pdf", "Scanned PDF", "A picture of a page, with no text to select"),
      libraryFile("text-in-images", "two-page-fax.tiff", "Two-page fax (.tiff)", "The data is on page 2"),
      libraryFile("text-in-images", "picture-in-word.docx", "Picture in Word (.docx)", "The screenshot pasted into a document"),
    ],
  },
  {
    id: "archives",
    label: "Zip Files and Archives",
    description: "Zip, 7z, and tar.gz, including a zip in a zip in a zip.",
    basePath: "/library/archives",
    files: [
      libraryFile("archives", "customers.zip", "Zip", "One CSV"),
      libraryFile("archives", "zip-in-zip-in-zip.zip", "Zip in a zip in a zip", "The CSV is three levels down"),
      libraryFile("archives", "one-file-in-500.zip", "500 files in a zip", "Only notes-337.txt has the data"),
      libraryFile("archives", "customers.7z", "7-Zip (.7z)", "One CSV"),
      libraryFile("archives", "customers.tar.gz", "Tar (.tar.gz)", "One CSV"),
    ],
  },
  {
    id: "password-protected",
    label: "Password-Protected Files",
    description: "A locked zip, Excel file, and PDF. The password is dlptest.",
    basePath: "/library/password-protected",
    files: [
      libraryFile("password-protected", "password-protected.zip", "Zip", "Password: dlptest"),
      libraryFile("password-protected", "password-protected.xlsx", "Excel (.xlsx)", "Password: dlptest"),
      libraryFile("password-protected", "password-protected.pdf", "PDF", "Password: dlptest"),
    ],
  },
  {
    id: "hidden-in-documents",
    label: "Hidden Inside Documents",
    description: "Data in comments, speaker notes, attachments, and hidden sheets.",
    basePath: "/library/hidden-in-documents",
    files: [
      libraryFile("hidden-in-documents", "hidden-sheet.xlsx", "Hidden sheet (.xlsx)", "The sheet you see is a small budget"),
      libraryFile("hidden-in-documents", "word-comment.docx", "Word comment (.docx)", "The data is only in a comment"),
      libraryFile("hidden-in-documents", "tracked-changes.docx", "Tracked changes (.docx)", "The data was deleted, but Track Changes kept it"),
      libraryFile("hidden-in-documents", "word-header.docx", "Word header (.docx)", "The data is in the page header"),
      libraryFile("hidden-in-documents", "file-properties.docx", "File properties (.docx)", "The data is in the Comments property"),
      libraryFile("hidden-in-documents", "speaker-notes.pptx", "Speaker notes (.pptx)", "Nothing on the slide itself"),
      libraryFile("hidden-in-documents", "excel-inside-powerpoint.pptx", "Excel inside PowerPoint (.pptx)", "A spreadsheet embedded in a slide"),
      libraryFile("hidden-in-documents", "pdf-attachment.pdf", "PDF attachment", "A CSV attached to the PDF"),
      libraryFile("hidden-in-documents", "email-attachment.eml", "Saved email (.eml)", "A CSV attached to the message"),
    ],
  },
  {
    id: "disguised-files",
    label: "Disguised Files",
    description: "Data that's been renamed, encoded, or written another way.",
    basePath: "/library/disguised-files",
    files: [
      libraryFile("disguised-files", "excel-renamed.jpg", "Excel file renamed to .jpg", "Change it back to .xlsx to open it"),
      libraryFile("disguised-files", "base64.txt", "Base64 text (.txt)", "The CSV, encoded as base64"),
      libraryFile("disguised-files", "utf-16.csv", "UTF-16 (.csv)", "The same CSV in a different text encoding"),
      libraryFile("disguised-files", "no-dashes.csv", "No dashes (.csv)", "489368350 in place of 489-36-8350"),
      libraryFile("disguised-files", "dots-for-dashes.csv", "Dots for dashes (.csv)", "489.36.8350 in place of 489-36-8350"),
    ],
  },
];
