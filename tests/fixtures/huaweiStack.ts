// Synthetic console capture using the documented V600 status table structure.
// The physical identifiers are the slot/port aliases outside the four service SFP+ ports.
export function huaweiStackRingCapture(model: string, master: 1 | 2 = 1, host = "lab-stack"): string {
  const prompt = `<${host}>`;
  const role1 = master === 1 ? "Master" : "Standby";
  const role2 = master === 2 ? "Master" : "Standby";
  return [
    `${prompt}display version`,
    "Huawei YunShan OS",
    "Version 1.24.1.1 (S5700 V600R024C10)",
    "HUAWEI CloudEngine S5735-L-V2 uptime is 0 day, 2 hours, 30 minutes",
    `${model}(${role1}) 1 : uptime is 0 day, 2 hours, 30 minutes`,
    `3.Board Type : ${model}`,
    `${model}(${role2}) 2 : uptime is 0 day, 2 hours, 26 minutes`,
    `3.Board Type : ${model}`,
    `${prompt}display stack`,
    "--------------------------------------------------------------------------------",
    "MemberID   Role      MAC              Priority DeviceType          Description",
    "--------------------------------------------------------------------------------",
    `1          ${role1}    0200-1234-abcd   100      ${model}`,
    `2          ${role2}   0200-1234-bcde   100      ${model}`,
    "--------------------------------------------------------------------------------",
    `${prompt}display stack topology`,
    "Stack Topology Type: Ring",
    "----------------------------------------------",
    "           Stack-Port 1        Stack-Port 2",
    "MemberID   Status   Neighbor  Status   Neighbor",
    "----------------------------------------------",
    "1          up       2         up       2",
    "2          up       1         up       1",
    "----------------------------------------------",
    "Stack Link:",
    "----------------------------------------------------------------------------",
    "Stack-Port     Port             Status PeerPort       PeerStatus",
    "----------------------------------------------------------------------------",
    "Stack-Port1/1  10GE1/0/5        up     10GE2/0/6      up",
    "Stack-Port1/2  10GE1/0/6        up     10GE2/0/5      up",
    "Stack-Port2/1  10GE2/0/5        up     10GE1/0/6      up",
    "Stack-Port2/2  10GE2/0/6        up     10GE1/0/5      up",
    "----------------------------------------------------------------------------",
    prompt,
  ].join("\n");
}
