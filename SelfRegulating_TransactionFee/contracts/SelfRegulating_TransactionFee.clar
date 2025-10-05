;; Adaptive Gas Market: Self-Regulating Transaction Fee Marketplace
;; A dynamic fee marketplace that adjusts prices based on transaction volume

;; Constants
(define-constant contract-owner tx-sender)
(define-constant err-owner-only (err u100))
(define-constant err-insufficient-payment (err u101))
(define-constant err-invalid-priority (err u102))
(define-constant err-epoch-not-ready (err u103))
(define-constant err-unauthorized (err u104))

;; Transactions per epoch threshold (auto-advance after X transactions)
(define-constant transactions-per-epoch u100)

;; Fee adjustment parameters
(define-constant max-fee-multiplier u500) ;; 5x max
(define-constant min-fee-multiplier u10)  ;; 0.1x min
(define-constant base-fee u1000) ;; Base fee in micro-STX

;; Priority levels
(define-constant priority-low u1)
(define-constant priority-medium u2)
(define-constant priority-high u3)

;; Data Variables
(define-data-var current-epoch uint u1)
(define-data-var epoch-tx-count uint u0)
(define-data-var current-multiplier uint u100) ;; 100 = 1x
(define-data-var total-revenue uint u0)
(define-data-var total-transactions uint u0)

;; Data Maps
(define-map epoch-stats
  uint
  {
    tx-count: uint,
    total-fees: uint,
    avg-priority: uint,
    demand-score: uint,
    final-multiplier: uint
  }
)

(define-map user-transactions
  { user: principal, epoch: uint }
  {
    tx-count: uint,
    total-paid: uint,
    avg-priority: uint
  }
)

(define-map priority-multipliers
  uint
  uint
)

;; Initialize priority multipliers
(map-set priority-multipliers priority-low u80)    ;; 0.8x
(map-set priority-multipliers priority-medium u100) ;; 1x
(map-set priority-multipliers priority-high u150)   ;; 1.5x

;; Read-only functions

(define-read-only (get-current-fee (priority uint))
  (let
    (
      (multiplier (var-get current-multiplier))
      (priority-mult (default-to u100 (map-get? priority-multipliers priority)))
      (calculated-fee (/ (* (* base-fee multiplier) priority-mult) u10000))
    )
    (ok calculated-fee)
  )
)

(define-read-only (get-epoch-info)
  (ok {
    current-epoch: (var-get current-epoch),
    epoch-tx-count: (var-get epoch-tx-count),
    current-multiplier: (var-get current-multiplier),
    txs-until-next-epoch: (- transactions-per-epoch (var-get epoch-tx-count)),
    total-transactions: (var-get total-transactions)
  })
)

(define-read-only (get-epoch-stats (epoch uint))
  (ok (map-get? epoch-stats epoch))
)

(define-read-only (get-user-stats (user principal) (epoch uint))
  (ok (map-get? user-transactions { user: user, epoch: epoch }))
)

(define-read-only (calculate-demand-score (tx-count uint) (avg-priority uint))
  ;; Demand score = (tx-count * avg-priority) / 100
  ;; Higher score means higher demand
  (/ (* tx-count avg-priority) u100)
)

(define-read-only (get-total-revenue)
  (ok (var-get total-revenue))
)

(define-read-only (get-market-status)
  (let
    (
      (current-mult (var-get current-multiplier))
      (epoch-txs (var-get epoch-tx-count))
      (progress-pct (/ (* epoch-txs u100) transactions-per-epoch))
    )
    (ok {
      multiplier: current-mult,
      market-condition: (if (>= current-mult u150) "high-demand"
                           (if (<= current-mult u50) "low-demand" "normal")),
      epoch-progress: progress-pct,
      base-fee: base-fee
    })
  )
)

;; Private functions

(define-private (update-epoch-stats (tx-count-delta uint) (fee uint) (priority uint))
  (begin
    (let
      (
        (epoch (var-get current-epoch))
        (current-stats (default-to 
          { tx-count: u0, total-fees: u0, avg-priority: u0, demand-score: u0, final-multiplier: u100 }
          (map-get? epoch-stats epoch)))
        (new-tx-count (+ (get tx-count current-stats) tx-count-delta))
        (new-total-fees (+ (get total-fees current-stats) fee))
        (new-avg-priority (if (is-eq new-tx-count u0)
                             priority
                             (/ (+ (* (get avg-priority current-stats) (get tx-count current-stats)) priority) new-tx-count)))
        (new-demand-score (calculate-demand-score new-tx-count new-avg-priority))
      )
      (map-set epoch-stats epoch {
        tx-count: new-tx-count,
        total-fees: new-total-fees,
        avg-priority: new-avg-priority,
        demand-score: new-demand-score,
        final-multiplier: (var-get current-multiplier)
      })
    )
    true
  )
)

(define-private (update-user-stats (user principal) (fee uint) (priority uint))
  (begin
    (let
      (
        (epoch (var-get current-epoch))
        (current-stats (default-to
          { tx-count: u0, total-paid: u0, avg-priority: u0 }
          (map-get? user-transactions { user: user, epoch: epoch })))
        (new-tx-count (+ (get tx-count current-stats) u1))
        (new-total-paid (+ (get total-paid current-stats) fee))
        (new-avg-priority (if (is-eq new-tx-count u0)
                             priority
                             (/ (+ (* (get avg-priority current-stats) (get tx-count current-stats)) priority) new-tx-count)))
      )
      (map-set user-transactions { user: user, epoch: epoch } {
        tx-count: new-tx-count,
        total-paid: new-total-paid,
        avg-priority: new-avg-priority
      })
    )
    true
  )
)

(define-private (adjust-multiplier (demand-score uint))
  (let
    (
      (current-mult (var-get current-multiplier))
      ;; Adjust multiplier based on demand
      ;; If demand > 150, increase; if demand < 50, decrease
      (increased-mult (+ current-mult u20))
      (decreased-mult (if (>= current-mult u20) (- current-mult u20) min-fee-multiplier))
      (new-mult (if (> demand-score u150)
                   (if (< increased-mult max-fee-multiplier) increased-mult max-fee-multiplier)
                   (if (< demand-score u50)
                      (if (> decreased-mult min-fee-multiplier) decreased-mult min-fee-multiplier)
                      current-mult)))
    )
    (var-set current-multiplier new-mult)
    new-mult
  )
)

(define-private (check-and-advance-epoch)
  (let
    (
      (epoch-txs (var-get epoch-tx-count))
    )
    (if (>= epoch-txs transactions-per-epoch)
      (begin
        ;; Get current epoch stats for adjustment
        (let
          (
            (epoch (var-get current-epoch))
            (stats (default-to 
              { tx-count: u0, total-fees: u0, avg-priority: u0, demand-score: u0, final-multiplier: u100 }
              (map-get? epoch-stats epoch)))
            (demand (get demand-score stats))
          )
          ;; Adjust multiplier for next epoch
          (adjust-multiplier demand)
          
          ;; Advance epoch
          (var-set current-epoch (+ epoch u1))
          (var-set epoch-tx-count u0)
        )
        true
      )
      false
    )
  )
)

;; Public functions

(define-public (submit-transaction (priority uint))
  (let
    (
      (fee-result (unwrap! (get-current-fee priority) err-invalid-priority))
      (payment (stx-get-balance tx-sender))
    )
    ;; Validate priority level
    (asserts! (or (is-eq priority priority-low) 
                  (is-eq priority priority-medium) 
                  (is-eq priority priority-high)) 
              err-invalid-priority)
    
    ;; Check sufficient balance
    (asserts! (>= payment fee-result) err-insufficient-payment)
    
    ;; Transfer fee to contract
    (try! (stx-transfer? fee-result tx-sender (as-contract tx-sender)))
    
    ;; Update statistics
    (update-epoch-stats u1 fee-result priority)
    (update-user-stats tx-sender fee-result priority)
    
    ;; Update counters
    (var-set total-revenue (+ (var-get total-revenue) fee-result))
    (var-set total-transactions (+ (var-get total-transactions) u1))
    (var-set epoch-tx-count (+ (var-get epoch-tx-count) u1))
    
    ;; Check if epoch should advance
    (check-and-advance-epoch)
    
    (ok { 
      fee-paid: fee-result, 
      epoch: (var-get current-epoch),
      tx-number: (var-get total-transactions)
    })
  )
)

(define-public (manual-advance-epoch)
  (let
    (
      (epoch (var-get current-epoch))
      (stats (default-to 
        { tx-count: u0, total-fees: u0, avg-priority: u0, demand-score: u0, final-multiplier: u100 }
        (map-get? epoch-stats epoch)))
      (demand (get demand-score stats))
    )
    ;; Allow manual advance if at least 50% of epoch is complete
    (asserts! (>= (var-get epoch-tx-count) (/ transactions-per-epoch u2)) err-epoch-not-ready)
    
    ;; Adjust multiplier for next epoch
    (let
      (
        (new-mult (adjust-multiplier demand))
      )
      ;; Advance epoch
      (var-set current-epoch (+ epoch u1))
      (var-set epoch-tx-count u0)
      
      (ok { 
        new-epoch: (var-get current-epoch),
        new-multiplier: new-mult,
        previous-demand: demand
      })
    )
  )
)

(define-public (set-priority-multiplier (priority uint) (multiplier uint))
  (begin
    (asserts! (is-eq tx-sender contract-owner) err-owner-only)
    (asserts! (or (is-eq priority priority-low) 
                  (is-eq priority priority-medium) 
                  (is-eq priority priority-high)) 
              err-invalid-priority)
    (ok (map-set priority-multipliers priority multiplier))
  )
)

(define-public (withdraw-revenue (amount uint))
  (begin
    (asserts! (is-eq tx-sender contract-owner) err-owner-only)
    (as-contract (stx-transfer? amount tx-sender contract-owner))
  )
)