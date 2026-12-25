import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const targetPath = path.resolve(
  __dirname,
  '../node_modules/react-native-screens/android/src/main/java/com/swmansion/rnscreens/ScreenStack.kt',
);

const MARKER = 'private var blurDepartingView: View? = null';
const OLD_BLUR_MARKER = 'eightbitlab.com.blurview.BlurViewCanvas';

const TRANSITION_ANCHOR = `    override fun startViewTransition(view: View) {
        super.startViewTransition(view)
        removalTransitionStarted = true
    }

    override fun endViewTransition(view: View) {
        super.endViewTransition(view)
        if (removalTransitionStarted) {
            removalTransitionStarted = false
            dispatchOnFinishTransitioning()
        }
    }`;

const TRANSITION_PATCHED = `    private var blurDepartingView: View? = null

    override fun startViewTransition(view: View) {
        super.startViewTransition(view)
        removalTransitionStarted = true
        blurDepartingView = view
    }

    override fun endViewTransition(view: View) {
        super.endViewTransition(view)
        if (blurDepartingView === view) {
            blurDepartingView = null
        }
        if (removalTransitionStarted) {
            removalTransitionStarted = false
            dispatchOnFinishTransitioning()
        }
    }`;

const DRAW_ANCHOR = `    override fun dispatchDraw(canvas: Canvas) {
        super.dispatchDraw(canvas)`;

const DRAW_PATCHED = `    override fun dispatchDraw(canvas: Canvas) {
        if (canvas.javaClass.name == "eightbitlab.com.blurview.BlurViewCanvas") {
            // Dimezis BlurView samples rootView on a software BlurViewCanvas inside
            // OnPreDrawListener before hardware performDraw(). Routing that pass through
            // super.dispatchDraw()/drawChild() runs legacy View.Animation and mutates
            // ScreenStack's drawingOps/reverseLastTwoChildren, causing exiting screens to
            // flash full-screen on their final frame.
            // During opaque push transitions (e.g. ios_from_right), Android moves the departing
            // (tabs) screen into mDisappearingChildren via startViewTransition(), leaving
            // childCount == 1 (only the incoming screen at x = 0). Sample blurDepartingView
            // instead so the bottom TabBar BlurView never stamps the incoming screen before it
            // slides in from the right.
            val topView = topScreenWrapper?.fragment?.view
            val topIsOpaque = topScreen?.isTransparent() != true
            val departing = blurDepartingView
            if (removalTransitionStarted &&
                goingForward &&
                topIsOpaque &&
                departing != null &&
                departing.visibility == View.VISIBLE &&
                departing.width > 0 &&
                departing.height > 0
            ) {
                val saveCount = canvas.save()
                canvas.translate(departing.left + departing.translationX, departing.top + departing.translationY)
                departing.draw(canvas)
                canvas.restoreToCount(saveCount)
                return
            }
            for (i in 0 until childCount) {
                val child = getChildAt(i)
                if (child.visibility != View.VISIBLE) continue
                if (childCount > 1 && topIsOpaque && topView != null) {
                    if (goingForward && child === topView) continue
                    if (!goingForward && child !== topView) continue
                }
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
let normalized = raw.replace(/\r\n/g, '\n');

if (!normalized.includes(TRANSITION_ANCHOR)) {
  console.warn('[patch-rn-screens-blur] Transition anchor not found in ScreenStack.kt; skipping.');
  process.exit(0);
}
normalized = normalized.replace(TRANSITION_ANCHOR, TRANSITION_PATCHED);

if (normalized.includes(OLD_BLUR_MARKER)) {
  const blockRegex = /    override fun dispatchDraw\(canvas: Canvas\) \{\n        if \(canvas\.javaClass\.name == "eightbitlab\.com\.blurview\.BlurViewCanvas"\) \{[\s\S]*?\n        super\.dispatchDraw\(canvas\)/;
  if (!blockRegex.test(normalized)) {
    console.warn('[patch-rn-screens-blur] Legacy dispatchDraw pattern mismatch; skipping.');
    process.exit(0);
  }
  normalized = normalized.replace(blockRegex, DRAW_PATCHED);
} else {
  if (!normalized.includes(DRAW_ANCHOR)) {
    console.warn('[patch-rn-screens-blur] Draw anchor not found in ScreenStack.kt; skipping.');
    process.exit(0);
  }
  normalized = normalized.replace(DRAW_ANCHOR, DRAW_PATCHED);
}

fs.writeFileSync(targetPath, normalized.replace(/\n/g, eol), 'utf8');
console.log('[patch-rn-screens-blur] Patched ScreenStack.kt successfully.');
