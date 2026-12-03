import { Bell, BellOff, CalendarClock, CheckCircle2, Settings2 } from "lucide-react";

type Props = { onOpenSettings: () => void };

export default function NotificationsPage({ onOpenSettings }: Props) {
  return (
    <>
      <section className="welcome-row">
        <div>
          <div className="date-line">YOUR WORKSPACE</div>
          <h1>Notifications</h1>
          <p>Important updates about your courses and attendance sessions.</p>
        </div>
        <span className="notification-preview-tag">INBOX</span>
      </section>

      <section className="panel notifications-panel">
        <div className="notifications-toolbar">
          <div>
            <span className="section-kicker">ACTIVITY CENTRE</span>
            <h2>Your updates</h2>
            <p>New activity will appear here when notification events are connected.</p>
          </div>
          <span className="notification-count">0 unread</span>
        </div>

        <div className="notification-empty">
          <span className="notification-empty-icon"><BellOff size={24} /></span>
          <h2>You're all caught up</h2>
          <p>There are no notifications to show right now. When a session reminder or attendance update is available, you'll find it here.</p>
          <button className="outline-button" onClick={onOpenSettings}><Settings2 size={15} /> Notification preferences</button>
        </div>
      </section>

      <section className="notification-types">
        <article className="panel notification-type-card">
          <span className="notification-type-icon blue"><CalendarClock size={18} /></span>
          <div><strong>Session updates</strong><p>Reminders and changes to your scheduled attendance sessions.</p></div>
        </article>
        <article className="panel notification-type-card">
          <span className="notification-type-icon green"><CheckCircle2 size={18} /></span>
          <div><strong>Attendance activity</strong><p>Updates when students successfully submit attendance.</p></div>
        </article>
        <article className="panel notification-type-card">
          <span className="notification-type-icon violet"><Bell size={18} /></span>
          <div><strong>Platform announcements</strong><p>Important service notices and new ClassAttendance features.</p></div>
        </article>
      </section>
      <p className="notification-disclaimer">This is the notification centre interface preview. Live in-app, email and push notifications are not connected yet.</p>
    </>
  );
}
