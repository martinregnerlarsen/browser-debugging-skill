# Device Viewport Presets

Common mobile and tablet viewport sizes for debugging responsive layouts. These are viewport dimensions only -- they do not include user-agent strings, deviceScaleFactor, or other Playwright device emulation settings.

## Usage

```typescript
// In your debug script:
await page.setViewportSize({ width: 390, height: 844 });
```

## Phone Presets

| Device | Width | Height |
|--------|-------|--------|
| iPhone SE | 375 | 667 |
| iPhone 12/13/14 | 390 | 844 |
| iPhone 14 Pro Max | 430 | 932 |
| iPhone 15 Pro | 393 | 852 |
| Pixel 7 | 412 | 915 |
| Samsung Galaxy S23 | 360 | 780 |

## Tablet Presets

| Device | Width | Height | Notes |
|--------|-------|--------|-------|
| iPad Mini | 768 | 1024 | Portrait |
| iPad Air | 820 | 1180 | Portrait |
| iPad Pro 11" | 834 | 1194 | Portrait |
| iPad Pro 12.9" | 1024 | 1366 | Portrait |

## Common Breakpoints

| Name | Width | Typical Use |
|------|-------|-------------|
| Mobile S | 320 | Smallest phones |
| Mobile M | 375 | Standard phone |
| Mobile L | 425 | Large phone |
| Tablet | 768 | Tablet portrait |
| Laptop | 1024 | Small laptop |
| Desktop | 1440 | Standard desktop |
