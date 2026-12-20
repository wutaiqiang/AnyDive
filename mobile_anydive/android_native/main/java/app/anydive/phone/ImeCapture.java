package app.anydive.phone;

/** Only text committed to our own editor can become a command. */
final class ImeCapture {
    interface Host {
        void later(Runnable task, long delay);
        void remove(Runnable task);
        boolean focused();
        void caption(String text);
        void submit(String text);
    }

    private final Host host;
    private Runnable pending;
    private long generation;
    private boolean active;

    ImeCapture(Host host) { this.host = host; }

    void start() { stop(); active = true; }
    boolean active() { return active; }
    long generation() { return generation; }

    void hold() {
        if (pending != null) host.remove(pending);
        pending = null;
        generation++;
    }

    void update(String text, boolean composing) {
        if (!active) return;
        hold();
        if (!host.focused()) { stop(); return; }
        host.caption(text);
        if (composing || text.trim().isEmpty()) return;
        final long current = generation;
        pending = () -> {
            if (!active || current != generation || !host.focused()) return;
            stop();
            host.submit(text.trim());
        };
        host.later(pending, 1200);
    }

    void stop() { active = false; hold(); }
}
