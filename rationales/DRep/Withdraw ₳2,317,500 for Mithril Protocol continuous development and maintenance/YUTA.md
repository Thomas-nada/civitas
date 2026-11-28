<!-- url: ipfs://Qmdg6J3a3GLQGDiLm6Da6CDeYMb2bor5TofbizcmFRb6aN -->
# YUTA

**Proposal:** Withdraw ₳2,317,500 for Mithril Protocol continuous development and maintenance
**Vote:** No
**Voter ID:** `drep1y2200we9c904un36tzaearntzzl63snffuul9qsk0te4utqfkke0w`

---

I vote NO on "Mithril Protocol continuous development and maintenance" (2,317,500 ADA, January–March 2027).

Of the 2,250,000 ADA of work, I can support ledger-state certification and maintenance and infrastructure operations (1,234,445 ADA, 55%). The other three new developments (1,015,555 ADA, 45%) have no verified demand or effect. Beyond that, I believe Mithril's main challenge lies before these three: the incentive to take part in signing. The longer-term cost is also not shown.

I accept the parts that are needed. I vote NO because I would like maintenance and operations to be separated from new development, and the parts without verified demand either removed or resubmitted with evidence of that demand.

1. The parts I can support

Ledger-state certification (514,445 ADA) turns today's fast bootstrap, which relies on a single IOG key's signature, into one verifiable by SPO stake signatures; db-sync, Blockfrost and Dingo raise the same point. It strengthens the security base and, once delivered, I expect many users to rely on it (this proposal covers a testnet MVP). Maintenance (303,333 ADA) and infrastructure operations (416,667 ADA) are what it costs to keep production running.

2. Three items without verified demand or effect

2-1 The Rust signer library (408,889 ADA) has no node implementation committed to using it. Counting by the implementation code in block headers (CIP-0203), 8 pools have produced blocks with non-Haskell nodes, and those that stopped signing after moving are CF's two pools (about 150M ADA). Amaru, the closest candidate user, has no signer in its current plan (through February 2027). In other words, so far only one operator has stopped signing for lack of this library, and the closest candidate user has not said how it would use it.

2-2 The relay setup tool (303,333 ADA) overlaps, for squid relay configuration, with Guild Operators' mithril-relay.sh (available since October 2023). In other words, it appears to duplicate an existing tool, and the proposal does not say what the new tool adds beyond it.

2-3 On the aggregator setup tool (303,333 ADA): a single, team-run production aggregator is a real weakness, but I found no one stating they would run one externally. I once considered running an aggregator just for distribution and decided against it because of cost, not setup effort. To decentralise, what is needed first is a view of who would run aggregators and at what cost, more than a setup tool.

2-4 In the previous contract, too, about 68% of the work (about 2.53M ADA) was new features. Five months in, one of those seven features runs on mainnet, three are on testnets only, and three are unfinished. Some of this is natural mid-development, but it means we cannot yet check whether the team picks new features where the demand is. Adding more new features on top of that calls for even more careful evidence of demand.

3. The prior issue: the incentive to sign

Stake participating in signing has stayed between 18% and 21% since February 2025 (about 18% now), and I found no period in which tooling improvements raised it. Public discussion centres on the absence of signer rewards. The team's meeting notes include a reward estimate in 2025, but the record of that discussion stops in April 2025. Rewards are not this team's decision alone, but I believe the design of ways to raise participation deserves attention before setup tools. The security of ledger-state certification also depends on how much stake signs.

4. The longer-term cost is not visible

The work costs USD 450,000 at USD 0.20 per ADA, or about USD 335,000 at today's price of about USD 0.149. The proposal says milestones may be reduced if the price falls, but does not say which. This is also a one-quarter bridge, and the amount of the "long-term plan from April 2027" is not given, so this quarter has to be judged without knowing what will be spent, and on what, over the longer term.

Disclosure: the pools I operate run Mithril signers. Signing is unpaid, but I benefit operationally from improved tooling.

(Figures as of 27–28 November 2026. Sources: the proposal and its budget application, db-sync, the Mithril aggregator's public API, GitHub, X.)

---

私は「Mithril Protocol continuous development and maintenance」（2,317,500 ADA・2027 年 1〜3 月）に NO を投票します。

作業 2,250,000 ADA のうち、台帳の状態の証明と、保守・基盤の運用（計 1,234,445 ADA・55%）は理解できます。しかし、残りの 3 つの新しい開発（計 1,015,555 ADA・45%）は、需要か効き目が確かめられません。さらに、Mithril のいちばんの課題は、この 3 つより前にある、署名に参加する動機づけだと考えます。この先の総額も示されていません。

必要な部分は認めます。保守・基盤の運用と新しい開発を分け、需要の確かめられない部分を外すか、その需要の証拠を添えて出し直してほしいと考え、NO とします。

① 理解できる部分

台帳の状態の証明（514,445 ADA）は、今は IOG の鍵 1 本の署名に頼っている速い立ち上げを、SPO のステークの署名で確かめられる形にする物で、db-sync・Blockfrost・Dingo が同じ点を挙げています。安全の土台として価値があり、できれば多くの利用者が使うと考えます（今回はテストネットでの MVP まで）。保守（303,333 ADA）と基盤の運用（416,667 ADA）は、本番を動かし続けるのに要る費用です。

② 需要か効き目が確かめられない 3 つ

2-1 署名役の Rust のライブラリ（408,889 ADA）は、使う予定のノードが示されていません。ブロックのヘッダーの実装の番号（CIP-0203）で数えると、Haskell 以外のノードでブロックを作ったプールは 8 つで、そこに移って署名をやめたのは CF の 2 プール（約 1.5 億 ADA）です。いちばん近い使い手の Amaru の今の計画（2027 年 2 月まで）に、署名役は載っていません。つまり、このライブラリが無いために署名をやめた例は今のところ 1 社だけで、いちばん近い使い手も、これをどう扱うかを示していません。

2-2 中継の設定の道具（303,333 ADA）は、squid の中継の設定の部分で、Guild Operators の mithril-relay.sh（2023 年 10 月から）と重なります。つまり、既にある道具と重なって見えますが、新しい道具が何を足すのか（重ならない範囲）が、提案からは分かりません。

2-3 アグリゲーターの設定の道具（303,333 ADA）について。アグリゲーターが今もチームの 1 台だけであることは課題ですが、外で運用すると名乗る者は見つけられませんでした。私も配るためだけのアグリゲーターを考えたことがありますが、やめた理由は手間ではなく費用でした。分散を進めるなら、先に要るのは設定の道具より、誰がどの費用で運用するかの見通しだと考えます。

2-4 前の契約でも、作業の約 68%（約 253 万 ADA）が新しい機能でした。契約から 5 か月の今、7 つのうち本番で動いているのは 1 つで、3 つは試験ネットまで、3 つは未完です。開発の途中なので仕方のない面はありますが、チームが需要のある分野を見極めて新しい機能を選べているかは、まだ答え合わせができません。その上にさらに新しい機能を重ねるなら、その需要はいっそう慎重に確かめる必要があると考えます。

③ その前にある課題：署名に参加する動機づけ

署名に参加するステークは、2025 年 2 月から 18〜21% の間で横ばい（今は約 18%）で、道具の改良で参加が増えた時期は見つけられませんでした。公開の議論の中心は、署名に報酬が無いことです。チームの会議の記録には 2025 年に報酬の見積もりがありますが、検討の記録は同年 4 月で止まっています。報酬を決めるのはこのチームだけの権限ではありませんが、参加率を上げる手立ての設計は、設定の道具より先に検討されてよいと考えます。台帳の状態の証明の安全も、署名するステークの量で決まります。

④ この先の総額が見えない

額は作業の分で 45 万ドル（1 ADA＝0.20 ドル換算）で、今の値段（約 0.149 ドル）では約 33.5 万ドルです。提案は値段が下がればマイルストーンを減らすと書きますが、どれを減らすかは決まっていません。また、これは 1 四半期だけのつなぎで、「2027 年 4 月からの長期の計画」の額が示されていません。長期で何にいくら使うかが見えないまま、この四半期の分を判断することになります。

開示：私が運営するプールは Mithril の署名をしています。署名は無報酬ですが、道具の改良で運用上の恩恵を受けます。

（数字は 2026 年 11 月 27〜28 日に取ったものです。出所：提案の本文と申請書、db-sync、Mithril のアグリゲーターの公開 API、GitHub、X）
