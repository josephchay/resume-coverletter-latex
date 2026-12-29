# LaTex Resume and Cover Letter Editor

Ensure MikTex installed (https://miktex.org/download), packages might sometimes be manually asked to install. Sample ss:
![alt text](miscellaneous/image.png)

## Editor

UI to edit the resume and cover letters in the browser:
```bash
py editor
```

Actionables for writing:

- Click any text in the preview to edit it. Drag the handles to reorder. The eye hides something from the PDF but keeps it in the `.tex` file, commented out.
- **Save** (Ctrl+S) writes the `.tex` file and its PDF. Only what was edited changes in the file, so editing it by hand still works too.
- **Design** has the margins, font, colours and spacing, and can fit the document on a number of pages.
- **Check** finds misspelled words, dates and names that are not written alike, another company's name left in a letter, links that no longer work, and shows what takes up the most space.
- **Versions** shows what changed since an earlier version, from git or kept by the editor, and takes back single changes. Work that was not saved is still there after closing the window.
- F1 lists the keyboard shortcuts.

Actionables for applying:

- **Applications** keeps track of each job: status, deadline, next step, notes, and the files to send.
- **Match** compares a job ad with the resume or letter, and makes a version of the resume for that job.
- **New letter** starts from a template (`cl.tex`, `cl2.tex`, `cl3.tex`, or one made from any letter). Paste a link to the job ad, or its text, to fill in the details.
- **Export** (Ctrl+E) makes a PDF, a Word document or plain text, also with the letter, resume and certificates in one PDF.

`letters/`, `resumes/`, `applications/` and `attachments/` stay out of git, because they name employers. Earlier versions and deleted files are in `build/editor/`. The editor only goes online to read a job ad from a link, to check links, or to look up a GitHub project, and only when asked to.

Tests: `py editor/test_editor.py`

## Automatic

Editor and generator for @ https://github.com/josephchay/claude-spam-automation-scripts/tree/main/resume-editor

## Manual

place sig pic file at root folder

Crop sig:
```bash
cd supplements
py crop_signature.py "signature.{ext}"
```

Cover letter line up from `cl.tex` template attributed to: https://tex.stackexchange.com/questions/687931/how-to-get-rid-of-some-lines-in-the-ottercv

more automation info @ [supplements\README.md](supplements\README.md)

Generate PDFs (sample):
```bash
pdflatex rs.tex
pdflatex cl.tex
```
