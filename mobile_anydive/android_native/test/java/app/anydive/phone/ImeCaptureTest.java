package app.anydive.phone;

import java.util.ArrayList;

public final class ImeCaptureTest {
    private static final class Host implements ImeCapture.Host {
        boolean focused = true;
        final ArrayList<String> captions = new ArrayList<>(), finals = new ArrayList<>();
        Runnable pending;
        public void later(Runnable task, long delay) {
            check(delay == 1200, "wrong settling time");
            pending = task;
        }
        public void remove(Runnable task) { if (pending == task) pending = null; }
        public boolean focused() { return focused; }
        public void caption(String text) { captions.add(text); }
        public void submit(String text) { finals.add(text); }
        void tick() { Runnable task = pending; pending = null; if (task != null) task.run(); }
    }
    private static void check(boolean pass, String why) {
        if (!pass) throw new AssertionError(why);
    }
    public static void main(String[] args) {
        Host host = new Host();
        ImeCapture capture = new ImeCapture(host);
        capture.update("ordinary typing", false);
        host.tick();
        check(host.finals.isEmpty(), "ordinary typing submitted");
        capture.start();
        capture.update("打开白", true);
        capture.update("打开百度", true);
        host.tick();
        check(host.finals.isEmpty(), "provisional text submitted");
        check(host.captions.size() == 2, "captions not revised");
        capture.update("打开百度", false);
        Runnable stale = host.pending;
        capture.update("打开百度地图", false);
        stale.run();
        check(host.finals.isEmpty(), "stale revision submitted");
        host.tick();
        host.tick();
        check(host.finals.size() == 1 && host.finals.get(0).equals("打开百度地图"), "commit must submit once");
        capture.start();
        capture.update("should stop", false);
        stale = host.pending;
        capture.stop();
        capture.start();
        stale.run();
        check(host.finals.size() == 1, "old session submitted");
        capture.update("focus lost", false);
        host.focused = false;
        host.tick();
        check(host.finals.size() == 1, "unfocused text submitted");
        host.focused = true;
        capture.start();
        capture.update("new composition", false);
        stale = host.pending;
        capture.hold();
        stale.run();
        check(host.finals.size() == 1, "pending composition submitted");
        capture.update("cancelled candidate", true);
        capture.update("", false);
        host.tick();
        check(host.finals.size() == 1, "cancelled text submitted");
        System.out.println("ImeCaptureTest passed");
    }
}
