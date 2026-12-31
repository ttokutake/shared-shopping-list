// 追加直後の品目1件から始める。クライアントは参照済みのどのリビジョンでも送信できる。
// 探索は購入と取り消しの2サイクルまで。時刻は追加からの経過ミリ秒で表す。
module item {
  pure val week = 7 * 24 * 60 * 60 * 1000
  var now: int
  var version: int
  var bought: int  // -1 は未購入
  var present: bool
  var changed: bool  // 通知対象となる利用者の変更操作
  var event: { kind: str, seen: int }
  var wasPresent: bool

  action init = all {
    now' = 0, version' = 0, bought' = -1, present' = true,
    changed' = false, event' = { kind: "add", seen: 0 }, wasPresent' = false,
  }

  action send(op: str, rev: int): bool = {
    val applies = present and rev == version and
      (op == "delete" or (op == "buy" and bought == -1) or (op == "undo" and bought >= 0))
    val update = applies and op != "delete"
    all {
      rev <= version, version < 4 or op == "delete",
      now' = now, event' = { kind: op, seen: rev }, wasPresent' = present,
      version' = if (update) version + 1 else version,
      bought' = if (update) (if (op == "buy") now else -1) else bought,
      present' = (present and not(applies and op == "delete")),
      changed' = applies,
    }
  }

  action alarm(t: int): bool = all {
    t >= now, now' = t, event' = { kind: "alarm", seen: version },
    version' = version, bought' = bought, wasPresent' = present,
    present' = (present and (bought == -1 or bought > t - week)),
    changed' = false,
  }

  action step = any {
    nondet op = Set("buy", "undo", "delete").oneOf()
    nondet rev = 0.to(4).oneOf()
    send(op, rev),
    nondet t = Set(1, week - 1, week, week + 1).oneOf()
    alarm(t),
  }

  val currentOnly = changed implies (wasPresent and
    (if (event.kind == "delete") event.seen == version else event.seen + 1 == version))
  val retention = (event.kind == "alarm") implies
    (not(changed) and (present == (wasPresent and (bought < 0 or now - bought < week))))

  // 古いリビジョンでの削除も初回購入の Alarm も、2回目の購入を消してはならない。
  run repurchaseTest = init.then(send("buy", 0)).then(send("undo", 1))
    .then(alarm(1)).then(send("buy", 2))
    .then(send("undo", 1)).expect(bought == 1 and not(changed))
    .then(send("delete", 0))
    .expect(present and not(changed))
    .then(alarm(week)).expect(present and bought == 1)
    .then(alarm(week + 1)).expect(not(present) and not(changed))
}
