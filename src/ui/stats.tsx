import { useState, useMemo, useEffect } from 'react'
import { ChevronLeft, ChevronRight, Check, Timer } from 'lucide-react'
import { calendar, localDate } from '../core/activity'
import type { Book, Day, Mark } from '../core/types'
import { api, time, date, Modal, Icon, Cover, Empty } from './components'

type Props = { books: Book[]; days: Day[]; marks: Mark[]; open: (book: Book) => void }
const monthOf = (d: Date) => d.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long' })
const minute = (s: number) => (s < 60 ? time(s) : Math.floor(s / 60) + ' 分钟')
export function Stats({ books, days, marks, open }: Props) {
  const [now] = useState(() => new Date())
  const [view, choose] = useState(now)
  const [goal, setGoal] = useState(0)
  const [show, settings] = useState(false)
  useEffect(() => {
    void api.settings().then((s) => setGoal(s.dailyMinutes ?? 0))
  }, [])
  const report = useMemo(() => calendar(days, now, goal, view), [days, goal, view])
  const selected = localDate(view)
  const isCurrent = monthOf(view) === monthOf(now)
  const changeMonth = (n: number) => choose(new Date(view.getFullYear(), view.getMonth() + n, 1, 12))
  const today = report.week.at(-1)!
  const weekMax = Math.max(1, ...report.week.map((d) => d.seconds))
  const monthTotal = report.month.reduce((total, d) => total + d.seconds, 0)
  const chosen = days.filter((d) => d.day === selected).sort((a, b) => b.seconds - a.seconds)
  const dayTotal = chosen.reduce((total, d) => total + d.seconds, 0)
  const remaining = Math.max(0, goal * 60 - today.seconds)
  const history = (book: Book, n: number, key: string) => (
    <button key={key} className="history row" onClick={() => open(book)}>
      <Cover book={book} />
      <b className="ellip">{book.title}</b>
      <span>{time(n)}</span>
      <ChevronRight />
    </button>
  )
  return (
    <div className="stats">
      <div className="stat-totals">
        {[
          [time(report.total), '阅读时间'],
          [report.days + ' 天', '阅读天数'],
          [books.filter((b) => b.finished).length, '读完的书'],
          [marks.filter((m) => m.kind !== 'bookmark').length, '划线与想法'],
        ].map(([value, text]) => (
          <div key={text}>
            <small>{text}</small>
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      <div className="goal-card row">
        <Timer />
        <div>
          <strong>今日阅读 {time(today.seconds)}</strong>
          {goal > 0 && (
            <small>
              {remaining ? '还需 ' + minute(remaining) : '今天已达标'} · 每天 {goal} 分钟
            </small>
          )}
          <p>
            连续 {report.current} 天 · 最长 {report.best} 天
            {goal ? ' · 按当前目标达标 ' + report.goals + ' 天' : ''}
          </p>
          {goal > 0 && <progress max={goal * 60} value={Math.min(goal * 60, today.seconds)} />}
        </div>
        <button className="outline" onClick={() => settings(true)}>
          {goal ? '修改目标' : '设置目标'}
        </button>
      </div>
      <div className="activity-grid">
        <section className="calendar">
          <div className="calendar-heading row">
            <h3>{monthOf(view)}</h3>
            {selected !== report.today && (
              <button className="subtle" onClick={() => choose(now)}>
                回到今天
              </button>
            )}
            <Icon name="上个月" onClick={() => changeMonth(-1)}>
              <ChevronLeft />
            </Icon>
            <Icon name="下个月" disabled={isCurrent} onClick={() => changeMonth(1)}>
              <ChevronRight />
            </Icon>
          </div>
          <div className="month-grid">
            {Array.from('一二三四五六日', (d) => (
              <small key={d}>{d}</small>
            ))}
            {Array.from({ length: (report.month[0].date.getDay() + 6) % 7 }, (_, i) => (
              <i key={i} />
            ))}
            {report.month.map((day) => {
              const depth = Math.min(4, Math.ceil(day.seconds / (goal ? goal * 15 : 450)))
              return (
                <button
                  key={day.day}
                  data-level={depth}
                  className={day.day === report.today ? 'today' : ''}
                  title={day.day + ' · ' + time(day.seconds)}
                  aria-pressed={selected === day.day}
                  aria-label={day.day + ' 阅读 ' + time(day.seconds)}
                  disabled={day.future}
                  onClick={() => choose(day.date)}
                >
                  {day.date.getDate()}
                  {day.met && <Check />}
                </button>
              )
            })}
          </div>
          <p className="muted">
            本月读了 {report.month.filter((d) => d.seconds).length} 天，共 {time(monthTotal)}。
          </p>
        </section>
        <div className="day-list">
          <h3>
            {date(+view)} · {time(dayTotal)}
          </h3>
          {chosen.map((d) => {
            const book = books.find((b) => b.id === d.book)
            return book ? (
              history(book, d.seconds, d.book)
            ) : (
              <p key={d.book} className="hint">
                已移入回收站的书 · {time(d.seconds)}
              </p>
            )
          })}
          {!chosen.length && <p className="hint">这一天没有阅读记录。</p>}
          <p className="timing-hint muted">仅在前台阅读时计时，连续两分钟没有操作会暂停。</p>
        </div>
      </div>
      <h2>近七天</h2>
      <div className="week">
        {report.week.map((d) => (
          <div key={d.day}>
            <span>{minute(d.seconds)}</span>
            <i style={{ height: 3 + (d.seconds / weekMax) * 107 + 'px' }} />
            <small>{d.date.toLocaleDateString('zh-CN', { weekday: 'short' })}</small>
          </div>
        ))}
      </div>
      <h2>阅读记录</h2>
      {books
        .filter((b) => b.opened)
        .sort((a, b) => b.opened - a.opened)
        .map((b) => history(b, b.seconds, b.id))}
      {!books.some((b) => b.opened) && <Empty title="开始读一本书后，在这里回顾进度" />}
      {show && (
        <Modal title="每日阅读目标" close={() => settings(false)}>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const n = Number(new FormData(e.currentTarget).get('minutes'))
              setGoal(n)
              void api.setting('dailyMinutes', n)
              settings(false)
            }}
          >
            <label>
              每天阅读分钟数
              <input
                data-focus="1"
                type="number"
                name="minutes"
                min="1"
                max="720"
                required
                defaultValue={goal || 20}
                onFocus={(e) => e.target.select()}
              />
            </label>
            <p className="hint">只用于日历和统计。改变目标后，历史达标天数会按新目标计算。</p>
            <div className="actions">
              {goal > 0 && (
                <button
                  type="button"
                  className="subtle"
                  onClick={() => {
                    setGoal(0)
                    void api.setting('dailyMinutes', 0)
                    settings(false)
                  }}
                >
                  关闭目标
                </button>
              )}
              <button className="primary">保存目标</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  )
}
