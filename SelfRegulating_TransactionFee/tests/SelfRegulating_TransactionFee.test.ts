import { describe, expect, it, beforeEach } from "vitest";
import { Cl } from "@stacks/transactions";

const accounts = simnet.getAccounts();
const deployer = accounts.get("deployer")!;
const user1 = accounts.get("wallet_1")!;
const user2 = accounts.get("wallet_2")!;

describe("Adaptive Gas Market Tests", () => {
  beforeEach(() => {
    simnet.setEpoch("3.0");
  });

  it("should initialize with correct default values", () => {
    const epochInfo = simnet.callReadOnlyFn(
      "SelfRegulating_TransactionFee",
      "get-epoch-info",
      [],
      deployer
    );
    
    expect(epochInfo.result).toHaveClarityType(ClarityType.ResponseOk);
    const info = Cl.unwrapOk(epochInfo.result);
    expect(Cl.uint(info['current-epoch'])).toBe(1);
    expect(Cl.uint(info['current-multiplier'])).toBe(100);
  });

  it("should calculate correct fee for low priority", () => {
    const fee = simnet.callReadOnlyFn(
      "SelfRegulating_TransactionFee",
      "get-current-fee",
      [Cl.uint(1)], // priority-low
      user1
    );
    
    expect(fee.result).toHaveClarityType(ClarityType.ResponseOk);
    // Base fee (1000) * multiplier (100) * priority (80) / 10000 = 800
    expect(Cl.unwrapOk(fee.result)).toBeUint(800);
  });

  it("should calculate correct fee for medium priority", () => {
    const fee = simnet.callReadOnlyFn(
      "SelfRegulating_TransactionFee",
      "get-current-fee",
      [Cl.uint(2)], // priority-medium
      user1
    );
    
    expect(fee.result).toHaveClarityType(ClarityType.ResponseOk);
    // Base fee (1000) * multiplier (100) * priority (100) / 10000 = 1000
    expect(Cl.unwrapOk(fee.result)).toBeUint(1000);
  });

  it("should calculate correct fee for high priority", () => {
    const fee = simnet.callReadOnlyFn(
      "SelfRegulating_TransactionFee",
      "get-current-fee",
      [Cl.uint(3)], // priority-high
      user1
    );
    
    expect(fee.result).toHaveClarityType(ClarityType.ResponseOk);
    // Base fee (1000) * multiplier (100) * priority (150) / 10000 = 1500
    expect(Cl.unwrapOk(fee.result)).toBeUint(1500);
  });

  it("should successfully submit a transaction", () => {
    const result = simnet.callPublicFn(
      "SelfRegulating_TransactionFee",
      "submit-transaction",
      [Cl.uint(2)], // priority-medium
      user1
    );
    
    expect(result.result).toHaveClarityType(ClarityType.ResponseOk);
    const response = Cl.unwrapOk(result.result);
    expect(Cl.uint(response['fee-paid'])).toBe(1000);
    expect(Cl.uint(response['epoch'])).toBe(1);
    expect(Cl.uint(response['tx-number'])).toBe(1);
  });

  it("should reject invalid priority level", () => {
    const result = simnet.callPublicFn(
      "SelfRegulating_TransactionFee",
      "submit-transaction",
      [Cl.uint(5)], // invalid priority
      user1
    );
    
    expect(result.result).toHaveClarityType(ClarityType.ResponseErr);
    expect(Cl.unwrapErr(result.result)).toBeUint(102); // err-invalid-priority
  });

  it("should update epoch statistics after transaction", () => {
    // Submit a transaction
    simnet.callPublicFn(
      "SelfRegulating_TransactionFee",
      "submit-transaction",
      [Cl.uint(3)], // priority-high
      user1
    );
    
    // Check epoch stats
    const stats = simnet.callReadOnlyFn(
      "SelfRegulating_TransactionFee",
      "get-epoch-stats",
      [Cl.uint(1)],
      deployer
    );
    
    expect(stats.result).toHaveClarityType(ClarityType.ResponseOk);
    const epochStats = Cl.unwrapSome(Cl.unwrapOk(stats.result));
    expect(Cl.uint(epochStats['tx-count'])).toBe(1);
    expect(Cl.uint(epochStats['total-fees'])).toBe(1500);
    expect(Cl.uint(epochStats['avg-priority'])).toBe(3);
  });

  it("should track user transaction statistics", () => {
    // Submit transactions
    simnet.callPublicFn(
      "SelfRegulating_TransactionFee",
      "submit-transaction",
      [Cl.uint(2)],
      user1
    );
    
    // Check user stats
    const userStats = simnet.callReadOnlyFn(
      "SelfRegulating_TransactionFee",
      "get-user-stats",
      [Cl.principal(user1), Cl.uint(1)],
      deployer
    );
    
    expect(userStats.result).toHaveClarityType(ClarityType.ResponseOk);
    const stats = Cl.unwrapSome(Cl.unwrapOk(userStats.result));
    expect(Cl.uint(stats['tx-count'])).toBe(1);
    expect(Cl.uint(stats['total-paid'])).toBe(1000);
  });

  it("should auto-advance epoch after 100 transactions", () => {
    // Submit 100 transactions to trigger epoch advancement
    for (let i = 0; i < 100; i++) {
      simnet.callPublicFn(
        "SelfRegulating_TransactionFee",
        "submit-transaction",
        [Cl.uint(3)], // high priority to increase demand
        user1
      );
    }
    
    const epochInfo = simnet.callReadOnlyFn(
      "SelfRegulating_TransactionFee",
      "get-epoch-info",
      [],
      deployer
    );
    
    const info = Cl.unwrapOk(epochInfo.result);
    expect(Cl.uint(info['current-epoch'])).toBe(2);
    expect(Cl.uint(info['epoch-tx-count'])).toBe(0);
  });

  it("should increase multiplier on high demand", () => {
    // Submit 100 high-priority transactions to create high demand
    for (let i = 0; i < 100; i++) {
      simnet.callPublicFn(
        "SelfRegulating_TransactionFee",
        "submit-transaction",
        [Cl.uint(3)], // priority-high
        user1
      );
    }
    
    const epochInfo = simnet.callReadOnlyFn(
      "SelfRegulating_TransactionFee",
      "get-epoch-info",
      [],
      deployer
    );
    
    const info = Cl.unwrapOk(epochInfo.result);
    // Multiplier should increase due to high demand (300 demand score)
    expect(Cl.uint(info['current-multiplier'])).toBeGreaterThan(100);
  });

  it("should allow manual epoch advancement at 50% completion", () => {
    // Submit 50 transactions (50% of epoch)
    for (let i = 0; i < 50; i++) {
      simnet.callPublicFn(
        "SelfRegulating_TransactionFee",
        "submit-transaction",
        [Cl.uint(2)],
        user1
      );
    }
    
    const result = simnet.callPublicFn(
      "SelfRegulating_TransactionFee",
      "manual-advance-epoch",
      [],
      deployer
    );
    
    expect(result.result).toHaveClarityType(ClarityType.ResponseOk);
    const response = Cl.unwrapOk(result.result);
    expect(Cl.uint(response['new-epoch'])).toBe(2);
  });

  it("should reject manual epoch advancement before 50% completion", () => {
    // Submit only 20 transactions (20% of epoch)
    for (let i = 0; i < 20; i++) {
      simnet.callPublicFn(
        "SelfRegulating_TransactionFee",
        "submit-transaction",
        [Cl.uint(2)],
        user1
      );
    }
    
    const result = simnet.callPublicFn(
      "SelfRegulating_TransactionFee",
      "manual-advance-epoch",
      [],
      deployer
    );
    
    expect(result.result).toHaveClarityType(ClarityType.ResponseErr);
    expect(Cl.unwrapErr(result.result)).toBeUint(103); // err-epoch-not-ready
  });

  it("should show correct market status", () => {
    const status = simnet.callReadOnlyFn(
      "SelfRegulating_TransactionFee",
      "get-market-status",
      [],
      deployer
    );
    
    expect(status.result).toHaveClarityType(ClarityType.ResponseOk);
    const marketStatus = Cl.unwrapOk(status.result);
    expect(Cl.uint(marketStatus['multiplier'])).toBe(100);
    expect(Cl.stringAscii(marketStatus['market-condition'])).toBe("normal");
  });

  it("should allow owner to withdraw revenue", () => {
    // Submit transactions to generate revenue
    for (let i = 0; i < 10; i++) {
      simnet.callPublicFn(
        "SelfRegulating_TransactionFee",
        "submit-transaction",
        [Cl.uint(2)],
        user1
      );
    }
    
    const result = simnet.callPublicFn(
      "SelfRegulating_TransactionFee",
      "withdraw-revenue",
      [Cl.uint(5000)], // Withdraw 5000 micro-STX
      deployer
    );
    
    expect(result.result).toHaveClarityType(ClarityType.ResponseOk);
  });

  it("should reject non-owner withdrawal attempts", () => {
    const result = simnet.callPublicFn(
      "SelfRegulating_TransactionFee",
      "withdraw-revenue",
      [Cl.uint(1000)],
      user1
    );
    
    expect(result.result).toHaveClarityType(ClarityType.ResponseErr);
    expect(Cl.unwrapErr(result.result)).toBeUint(100); // err-owner-only
  });

  it("should allow owner to update priority multipliers", () => {
    const result = simnet.callPublicFn(
      "SelfRegulating_TransactionFee",
      "set-priority-multiplier",
      [Cl.uint(1), Cl.uint(90)], // Set low priority to 90
      deployer
    );
    
    expect(result.result).toHaveClarityType(ClarityType.ResponseOk);
    
    // Verify the new fee calculation
    const fee = simnet.callReadOnlyFn(
      "SelfRegulating_TransactionFee",
      "get-current-fee",
      [Cl.uint(1)],
      user1
    );
    
    expect(Cl.unwrapOk(fee.result)).toBeUint(900); // 1000 * 100 * 90 / 10000
  });
});