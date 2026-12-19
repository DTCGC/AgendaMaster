"""
Builds the member-introduction slide deck for AgendaMaster from the /tutorial screenshots.

    python scripts/tutorial-slides/build_deck.py

Needs python-pptx, Pillow and qrcode (`pip install python-pptx "qrcode[pil]"`). Writes
docs/slides/AgendaMaster-Introduction.pptx. Text on the slides is kept bare on purpose; the talking
points for each slide are in its speaker notes.
"""
import io
from pathlib import Path

import qrcode
from PIL import Image
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.util import Emu, Inches, Pt

ROOT = Path(__file__).resolve().parents[2]
SHOTS = ROOT / "app" / "tutorial" / "screenshots"
LOGO = ROOT / "public" / "assets" / "images" / "LoyalBlue" / "GavelClubLogoLoyalBlue-RGB.png"
OUT = ROOT / "docs" / "slides" / "AgendaMaster-Introduction.pptx"
TUTORIAL_URL = "https://agendas.coquitlamgavel.com/tutorial"

# Club colours (same as the app's Tailwind brand colours).
BLUE = RGBColor(0x00, 0x41, 0x65)  # Loyal Blue
YELLOW = RGBColor(0xF2, 0xDF, 0x74)  # Happy Yellow
MAROON = RGBColor(0x77, 0x24, 0x32)  # True Maroon
SKY = RGBColor(0xA3, 0xC2, 0xD9)  # light blue panel
PAPER = RGBColor(0xF5, 0xF7, 0xF9)
WHITE = RGBColor(0xFF, 0xFF, 0xFF)
INK = RGBColor(0x33, 0x3F, 0x48)
GREY = RGBColor(0x8A, 0x94, 0x9B)

BLACK_FONT = "Montserrat Black"
HEAVY = "Montserrat ExtraBold"
BOLD = "Montserrat SemiBold"
BODY = "Montserrat"

W, H = Inches(13.333), Inches(7.5)
BAND_H = Inches(1.2)
RULE_H = Inches(0.09)

prs = Presentation()
prs.slide_width, prs.slide_height = W, H
BLANK = prs.slide_layouts[6]


# ---------------------------------------------------------------- helpers
def rect(slide, x, y, w, h, fill, shape=MSO_SHAPE.RECTANGLE):
    s = slide.shapes.add_shape(shape, x, y, w, h)
    s.fill.solid()
    s.fill.fore_color.rgb = fill
    s.line.fill.background()
    s.shadow.inherit = False
    return s


def text(slide, x, y, w, h, runs, size=20, color=INK, font=BODY, align=PP_ALIGN.LEFT,
         anchor=MSO_ANCHOR.TOP, spacing=1.1):
    """Adds a text box. `runs` is a string, or a list of paragraphs, each a string or [(text, font, color[, size])]."""
    tb = slide.shapes.add_textbox(x, y, w, h)
    tf = tb.text_frame
    tf.word_wrap = True
    tf.vertical_anchor = anchor
    tf.margin_left = tf.margin_right = tf.margin_top = tf.margin_bottom = 0
    paras = runs if isinstance(runs, list) else [runs]
    for i, para in enumerate(paras):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        p.alignment = align
        p.line_spacing = spacing
        for part in (para if isinstance(para, list) else [(para, font, color)]):
            r = p.add_run()
            r.text = part[0]
            r.font.name, r.font.size, r.font.color.rgb = part[1], Pt(part[3] if len(part) > 3 else size), part[2]
    return tb


def picture(slide, path, x, y, w, h, border=Pt(4.5), align="center", valign="middle"):
    """Places an image inside the box (x, y, w, h), keeping its shape, framed in club blue."""
    iw, ih = Image.open(path).size
    scale = min(w / iw, h / ih)
    pw, ph = int(iw * scale), int(ih * scale)
    px = x + (w - pw) // 2 if align == "center" else x
    py = y if valign == "top" else y + (h - ph) // 2
    pic = slide.shapes.add_picture(str(path), px, py, pw, ph)
    if border:
        pic.line.color.rgb = BLUE
        pic.line.width = border
    return pic


def logo_badge(slide, x, y, d):
    """The Gavel Club logo on a white disc."""
    rect(slide, x, y, d, d, WHITE, MSO_SHAPE.OVAL)
    pad = int(d * 0.06)
    slide.shapes.add_picture(str(LOGO), x + pad, y + pad, d - 2 * pad, d - 2 * pad)


def number_badge(slide, n, x, y, d=Inches(0.55), fill=BLUE, color=WHITE):
    b = rect(slide, x, y, d, d, fill, MSO_SHAPE.OVAL)
    tf = b.text_frame
    tf.margin_left = tf.margin_right = tf.margin_top = tf.margin_bottom = 0
    tf.vertical_anchor = MSO_ANCHOR.MIDDLE
    p = tf.paragraphs[0]
    p.alignment = PP_ALIGN.CENTER
    r = p.add_run()
    r.text = str(n)
    r.font.name, r.font.size, r.font.color.rgb = HEAVY, Pt(int(d / Inches(1) * 36)), color
    return b


def bullets(slide, x, y, w, items, size=22, gap=Inches(0.95)):
    """Big, sparse bullets: a yellow chevron block and one short line each."""
    for i, item in enumerate(items):
        top = y + i * gap
        chev = rect(slide, x, top + Inches(0.06), Inches(0.32), Inches(0.32), YELLOW, MSO_SHAPE.CHEVRON)
        chev.line.fill.background()
        if isinstance(item, tuple):
            head, sub = item
            text(slide, x + Inches(0.6), top, w - Inches(0.6), gap,
                 [[(head, HEAVY, BLUE)], [(sub, BODY, INK, round(size * 0.8))]], size=size, spacing=1.05)
        else:
            text(slide, x + Inches(0.6), top, w - Inches(0.6), gap, [[(item, BOLD, INK)]], size=size)


def notes(slide, s):
    slide.notes_slide.notes_text_frame.text = s.strip()


page_no = 0


def content_slide(title, kicker=None):
    """White slide with the blue title band and yellow rule, as in the club's documents."""
    global page_no
    page_no += 1
    s = prs.slides.add_slide(BLANK)
    rect(s, 0, 0, W, H, PAPER)
    rect(s, 0, 0, W, BAND_H, BLUE)
    rect(s, 0, BAND_H, W, RULE_H, YELLOW)
    text(s, Inches(0.6), 0, Inches(10.5), BAND_H, title, size=34, color=WHITE, font=HEAVY,
         anchor=MSO_ANCHOR.MIDDLE)
    if kicker:
        text(s, Inches(8.5), 0, Inches(3.3), BAND_H, kicker.upper(), size=12, color=YELLOW, font=BOLD,
             anchor=MSO_ANCHOR.MIDDLE, align=PP_ALIGN.RIGHT)
    logo_badge(s, W - Inches(1.2), Inches(0.17), Inches(0.86))
    # footer
    text(s, Inches(0.6), H - Inches(0.45), Inches(8), Inches(0.3), "Downtown Coquitlam Gavel Club  ·  AgendaMaster",
         size=10, color=GREY, font=BODY)
    text(s, W - Inches(1.6), H - Inches(0.45), Inches(1), Inches(0.3), str(page_no + 1), size=10, color=GREY,
         font=BOLD, align=PP_ALIGN.RIGHT)
    return s


def shot(name):
    return SHOTS / f"{name}.png"


# ---------------------------------------------------------------- 1. title
s = prs.slides.add_slide(BLANK)
split = Inches(3.9)
rect(s, 0, 0, W, split, BLUE)
rect(s, 0, split, W, H - split, SKY)
rect(s, 0, split - RULE_H // 2, W, RULE_H, YELLOW)
d = Inches(2.5)
logo_badge(s, (W - d) // 2, split - d // 2 - Inches(0.3), d)
text(s, 0, Inches(0.75), W, Inches(0.6), "DOWNTOWN COQUITLAM GAVEL CLUB", size=20, color=YELLOW, font=BOLD,
     align=PP_ALIGN.CENTER)
text(s, 0, Inches(4.95), W, Inches(1.0), "AgendaMaster", size=60, color=BLUE, font=BLACK_FONT,
     align=PP_ALIGN.CENTER)
text(s, 0, Inches(6.05), W, Inches(0.5), "Our club's new meeting app", size=24, color=BLUE, font=BODY,
     align=PP_ALIGN.CENTER)
notes(s, """
Welcome. Today: a quick tour of AgendaMaster, the club's own website for running our meetings.
It takes about five minutes. Hold questions for the end.
""")

# ---------------------------------------------------------------- 2. what is it
s = content_slide("What is AgendaMaster?")
bullets(s, Inches(0.7), Inches(1.95), Inches(5.2), [
    ("See your role", "for every meeting, any time"),
    ("Agendas in minutes", "built and emailed by the Toastmaster"),
    ("Fair minor roles", "everyone gets their turn"),
], size=22, gap=Inches(1.35))
picture(s, shot("landing"), Inches(6.1), Inches(1.65), Inches(6.6), Inches(5.1))
text(s, Inches(0.7), Inches(6.05), Inches(5.2), Inches(0.5),
     [[("agendas.coquitlamgavel.com", HEAVY, MAROON)]], size=18)
notes(s, """
- It's our club's own website, run by the executive team.
- Every member can see who has which role at the next meeting.
- The Toastmaster builds the agenda and emails it to everyone in a few clicks: no copying templates.
- Minor roles are filled in fairly: members who haven't had a role in a while go first.
- Your Google info is only used to make and send agendas. The Privacy Policy is on the site.
""")

# ---------------------------------------------------------------- 3. getting an account
s = content_slide("Getting your account", "3 steps")
cols = [
    ("login", "Sign in with Google", "A parent's account is fine"),
    ("complete-profile", "Type your own name", "Shown on every agenda"),
    ("pending", "Wait for approval", "You'll get an email"),
]
col_w, gap = Inches(3.85), Inches(0.3)
left = (W - 3 * col_w - 2 * gap) // 2
for i, (img, head, sub) in enumerate(cols):
    x = left + i * (col_w + gap)
    number_badge(s, i + 1, x, Inches(1.6))
    text(s, x + Inches(0.7), Inches(1.55), col_w - Inches(0.7), Inches(0.75),
         [[(head, HEAVY, BLUE)], [(sub, BODY, INK)]], size=16, spacing=1.0)
    picture(s, shot(img), x, Inches(2.5), col_w, Inches(4.35))
notes(s, """
1. Go to the site and press "Sign in with Google". You don't need your own Gmail: a parent's or family
   Google account works. Google asks permission to make spreadsheets and send email for you. Press Allow;
   that's how your agenda gets made and sent when you're Toastmaster.
2. Type YOUR name, even if the Google account is your parent's.
3. An executive approves every new account. You'll get an email, and the page lets you in by itself.
""")

# ---------------------------------------------------------------- 4. no google / parents
s = content_slide("No Google? Parents?")
card_w, card_h = Inches(6.0), Inches(2.25)
for i, (head, lines) in enumerate([
    ("No Google account", ["Register with email instead", "(on the login page)"]),
    ("Parents & guests", ["Join the Guest Mailing List", "Agendas + club news. No account needed."]),
]):
    y = Inches(1.75) + i * (card_h + Inches(0.35))
    rect(s, Inches(0.7), y, card_w, card_h, WHITE, MSO_SHAPE.ROUNDED_RECTANGLE).adjustments[0] = 0.08
    rect(s, Inches(0.7), y, Inches(0.16), card_h, MAROON if i == 0 else BLUE)
    text(s, Inches(1.2), y + Inches(0.35), card_w - Inches(0.8), card_h - Inches(0.5),
         [[(head, HEAVY, BLUE, 24)], [(lines[0], BOLD, INK, 18)], [(lines[1], BODY, GREY, 15)]], spacing=1.3)
picture(s, shot("guest-list"), Inches(7.4), Inches(1.6), Inches(5.3), Inches(5.25))
notes(s, """
- Members with no Google account at all can register with an email and password. Google is still
  recommended: there's no "forgot password", so a lost password means an executive has to help you start over.
- Parents and other guests: type your email under "Guest Mailing List" on the login page. No account, no
  approval. You'll get every agenda email from each week's Toastmaster, plus club announcements.
- To stop the emails, ask an executive to remove the address.
""")

# ---------------------------------------------------------------- 5. dashboard
s = content_slide("Your meeting dashboard")
picture(s, shot("dashboard-member"), Inches(0.7), Inches(1.6), Inches(6.6), Inches(5.3))
bullets(s, Inches(7.8), Inches(2.1), Inches(4.9), [
    "Your role, front and centre",
    "Everyone else's roles",
    "Meeting date, time & theme",
], size=22, gap=Inches(1.1))
text(s, Inches(7.8), Inches(5.6), Inches(4.9), Inches(0.8),
     [[("Major roles are set by the executives.", BODY, GREY)]], size=15)
notes(s, """
- Once you're approved, this is what you see: the next meeting's full roster, with your role at the top.
- Until the Toastmaster finishes preparing, it says "Waiting for Agenda Details".
- The executives assign the major roles: Toastmaster, Speakers, Table Topics Master and Quizmaster.
  The rest are filled in when the Toastmaster prepares the agenda.
""")

# ---------------------------------------------------------------- 6. section: toastmaster
s = prs.slides.add_slide(BLANK)
page_no += 1
rect(s, 0, 0, W, H, BLUE)
rect(s, 0, H - Inches(0.6), W, Inches(0.6), SKY)
rect(s, 0, H - Inches(0.6) - RULE_H // 2, W, RULE_H, YELLOW)
logo_badge(s, Inches(0.9), Inches(2.25), Inches(2.5))
text(s, Inches(3.9), Inches(2.45), Inches(8.6), Inches(0.5), "FOR TOASTMASTERS", size=18, color=YELLOW,
     font=BOLD)
rect(s, Inches(3.9), Inches(2.95), Inches(1.2), Inches(0.07), YELLOW)
text(s, Inches(3.9), Inches(3.1), Inches(8.6), Inches(1.0), "Preparing the meeting", size=48, color=WHITE,
     font=BLACK_FONT)
text(s, Inches(3.9), Inches(4.15), Inches(8.6), Inches(0.8), "The app does the busywork. You plan the meeting.",
     size=20, color=SKY, font=BODY)
notes(s, """
Now the part that changes the most: being the Toastmaster.
Your job is still to plan and run an engaging, organized meeting. The app handles the agenda, the minor
roles and the email.
""")

# ---------------------------------------------------------------- 7. four steps
s = content_slide("Four steps, one screen", "Begin Meeting Prep")
steps = [
    ("step1-draft", "Write the email"),
    ("step2-settings", "Theme & Question"),
    ("step3-roles", "Check the roles"),
    ("step4-finalize", "Create & send"),
]
tile_w, gap = Inches(2.85), Inches(0.25)
left = (W - 4 * tile_w - 3 * gap) // 2
for i, (img, label) in enumerate(steps):
    x = left + i * (tile_w + gap)
    picture(s, shot(img), x, Inches(1.75), tile_w, Inches(3.3), border=Pt(3), valign="top")
    number_badge(s, i + 1, x + (tile_w - Inches(0.6)) // 2, Inches(5.0), Inches(0.6))
    text(s, x, Inches(5.75), tile_w, Inches(0.5), label, size=18, color=BLUE, font=HEAVY, align=PP_ALIGN.CENTER)
notes(s, """
When you're Toastmaster, a yellow "Your Role: Toastmaster" card appears on your dashboard.
Press "Begin Meeting Prep" and you get four steps:
1. Write your email: intro, theme, Question of the Day, and a reminder to confirm roles.
   The agenda link and the recipients are added for you.
2. Pick the meeting theme and the Question of the Day.
3. Check the roles.
4. Review, then create and send.
Your draft saves as you type, on that device, so you can come back later.
There's a full example email in the tutorial.
""")

# ---------------------------------------------------------------- 8. roles
s = content_slide("The roles fill themselves", "Step 3")
picture(s, shot("step3-roles"), Inches(0.7), Inches(1.6), Inches(6.4), Inches(5.3))
bullets(s, Inches(7.6), Inches(1.95), Inches(5.1), [
    ("Filled in fairly", "longest wait goes first"),
    ("Change any role", "with its dropdown"),
    ("Regenerate", "to reshuffle"),
    ("Attendance List", "who's free to step in"),
], size=20, gap=Inches(1.15))
notes(s, """
- The minor roles are filled in for you. Members who haven't had a role in a while go first.
- If a member asks for a certain role, try to make it happen with the dropdown.
- "Regenerate" reshuffles the minor roles.
- Major roles come from the executives: leave "Edit Major Roles" off unless they ask.
- The Backup Speaker only speaks if a speaker drops out.
- The Attendance List shows who has no role: the first people to ask when someone is absent.
""")

# ---------------------------------------------------------------- 9. one click
s = content_slide("One click does it all", "Step 4")
bullets(s, Inches(0.7), Inches(1.95), Inches(6.2), [
    ("Agenda made", "as a Google Sheet"),
    ("Email sent", "from your Gmail, to everyone"),
    ("Dashboard updated", "everyone sees their role"),
], size=22, gap=Inches(1.4))
text(s, Inches(0.7), Inches(6.1), Inches(6), Inches(0.5),
     [[("Press it once.", HEAVY, MAROON)]], size=20)
picture(s, shot("agenda-example"), Inches(7.3), Inches(1.55), Inches(5.4), Inches(5.4))
notes(s, """
"Create Agenda & Send Email" does everything at once:
- Creates the agenda as a Google Sheet in your account. Anyone with the link can view it, nobody can
  change it by accident.
- Sends your email from your own Gmail to every member and everyone on the guest mailing list, with the
  agenda link. Nobody sees anyone else's address, and replies come to you.
- If something goes wrong, there's a "Copy to Clipboard" button: save your work and contact an executive.
(The agenda shown uses made-up names.)
""")

# ---------------------------------------------------------------- 10. update agenda
s = content_slide("Plans change? Update Agenda")
picture(s, shot("update-mode"), Inches(0.7), Inches(1.6), Inches(6.6), Inches(5.3))
bullets(s, Inches(7.8), Inches(1.95), Inches(4.9), [
    ("Change roles any time", "even after sending"),
    ("Sheet updates itself", "with a changelog note"),
    ("Tell who changed", "the email isn't re-sent"),
], size=20, gap=Inches(1.3))
rect(s, Inches(7.8), Inches(5.85), Inches(4.9), Inches(0.75), MAROON, MSO_SHAPE.ROUNDED_RECTANGLE)
text(s, Inches(7.8), Inches(5.85), Inches(4.9), Inches(0.75), "Don't edit the Google Sheet by hand",
     size=16, color=WHITE, font=HEAVY, align=PP_ALIGN.CENTER, anchor=MSO_ANCHOR.MIDDLE)
notes(s, """
- Someone can't make it, or two members want to swap? After sending, the dashboard button says
  "Update Agenda". Change the roles and press "Save & Close".
- The dashboard and the sheet update right away, and a note is added to the sheet's changelog.
- The email is NOT sent again, so let the affected members know yourself.
- Don't type changes into the Google Sheet: at 6:30 PM on meeting day it's reset to match AgendaMaster.
- Executives can make changes for you if you're stuck.
""")

# ---------------------------------------------------------------- 11. learn more
s = prs.slides.add_slide(BLANK)
page_no += 1
rect(s, 0, 0, W, H, BLUE)
rect(s, 0, H - Inches(1.5), W, H, SKY)
rect(s, 0, H - Inches(1.5) - RULE_H // 2, W, RULE_H, YELLOW)
text(s, Inches(0.9), Inches(1.1), Inches(7.4), Inches(0.5), "THE FULL TUTORIAL", size=18, color=YELLOW, font=BOLD)
text(s, Inches(0.9), Inches(1.65), Inches(7.4), Inches(1.9), "Step-by-step, with pictures",
     size=44, color=WHITE, font=BLACK_FONT, spacing=0.95)
text(s, Inches(0.9), Inches(3.55), Inches(7.4), Inches(1.2),
     [[("Accounts and the mailing list: open to everyone", BODY, SKY)],
      [("Toastmaster guide: members only", BODY, SKY)]], size=18, spacing=1.35)
text(s, Inches(0.9), H - Inches(1.5), Inches(8), Inches(1.5), "Questions?", size=36, color=BLUE,
     font=BLACK_FONT, anchor=MSO_ANCHOR.MIDDLE)

qr = qrcode.QRCode(border=2, box_size=20, error_correction=qrcode.constants.ERROR_CORRECT_M)
qr.add_data(TUTORIAL_URL)
qr_img = qr.make_image(fill_color="#004165", back_color="white").convert("RGB")
buf = io.BytesIO()
qr_img.save(buf, format="PNG")
buf.seek(0)
qd = Inches(3.6)
qx, qy = W - Inches(0.9) - qd, Inches(1.05)
rect(s, qx - Inches(0.15), qy - Inches(0.15), qd + Inches(0.3), qd + Inches(0.3), WHITE,
     MSO_SHAPE.ROUNDED_RECTANGLE).adjustments[0] = 0.06
s.shapes.add_picture(buf, qx, qy, qd, qd)
text(s, qx - Inches(0.6), qy + qd + Inches(0.3), qd + Inches(1.2), Inches(0.4),
     "agendas.coquitlamgavel.com/tutorial", size=14, color=YELLOW, font=BOLD, align=PP_ALIGN.CENTER)
notes(s, """
- Everything today, and more, is in the tutorial: scan the code or press "Tutorial" at the top of the site.
- Creating an account and the parents' mailing list are open to everyone.
- The Toastmaster guide and meeting-day tips are for signed-in members.
- Stuck? Ask an executive, or email coquitlamgavel@gmail.com.
Questions?
""")

OUT.parent.mkdir(parents=True, exist_ok=True)
prs.save(OUT)
print(f"wrote {OUT.relative_to(ROOT)} ({len(prs.slides)} slides)")
