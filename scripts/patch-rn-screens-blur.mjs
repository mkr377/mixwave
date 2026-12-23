import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const targetPath = path.resolve(
  __dirname,
  '../node_modules/react-native-screens/android/src/main/java/com/swmansion/rnscreens/ScreenStack.kt',
);

const MARKER = 'eightbitlab.com.blurview.BlurViewCanvas';
const ANCHOR = `    override fun dispatchDraw(canvas: Canvas) {
        super.dispatchDraw(canvas)`;

const PATCHED = `    override fun dispatchDraw(canvas: Canvas) {
        if (canvas.javaClass.name == "eightbitlab.com.blurview.BlurViewCanvas") {
            // Dimezis BlurView samples rootView on a software BlurViewCanvas inside
            // OnPreDrawListener before hardware performDraw(). Routing that pass through
            // super.dispatchDraw()/drawChild() runs legacy View.Animation and mutates
            // ScreenStack's drawingOps/reverseLastTwoChildren, causing exiting screens to
            // flash full-screen on their final frame. Draw attached children directly here
            // so real-time blur stays live with zero transition interference.
            for (i in 0 until childCount) {
                val child = getChildAt(i)
                if (child.visibility != View.VISIBLE) continue
                val saveCount = canvas.save()
                canvas.translate(child.left + child.translationX, child.top + child.translationY)
                child.draw(canvas)
                canvas.restoreToCount(saveCount)
            }
            return
        }

        super.dispatchDraw(canvas)`;

if (!fs.existsSync(targetPath)) {
  console.log('[patch-rn-screens-blur] ScreenStack.kt not found, skipping.');
  process.exit(0);
}

const raw = fs.readFileSync(targetPath, 'utf8');
if (raw.includes(MARKER)) {
  console.log('[patch-rn-screens-blur] Already patched.');
  process.exit(0);
}

const eol = raw.includes('\r\n') ? '\r\n' : '\n';
const normalized = raw.replace(/\r\n/g, '\n');
if (!normalized.includes(ANCHOR)) {
  console.warn('[patch-rn-screens-blur] Anchor not found in ScreenStack.kt; skipping.');
  process.exit(0);
}

const updated = normalized.replace(ANCHOR, PATCHED).replace(/\n/g, eol);
fs.writeFileSync(targetPath, updated, 'utf8');
console.log('[patch-rn-screens-blur] Patched ScreenStack.kt successfully.');
