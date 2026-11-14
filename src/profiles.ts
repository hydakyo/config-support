export const internalStandard = {
  id: "FGT-BL-001",
  version: "0.1",
  state: "Dự thảo nội bộ",
};

export const profiles = [
  {
    id: "standard",
    label: "Baseline nội bộ",
    timezone: "manual",
    idleMinutes: "5",
    tls: "modern",
    lockoutAttempts: 3,
    lockoutSeconds: 60,
    passwordLength: 14,
    localLogDays: 30,
  },
];

export const timezoneOptions = [{ value: "manual", label: "Theo quy ước vận hành, xác nhận trên thiết bị" }];
