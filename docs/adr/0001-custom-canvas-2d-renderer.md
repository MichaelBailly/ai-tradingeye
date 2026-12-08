# Custom HTML5 Canvas 2D Chart Renderer

We will build the candlestick chart engine from scratch on HTML5 Canvas 2D (with HiDPI `devicePixelRatio` scaling, viewport culling, and a dirty-flag `requestAnimationFrame` loop) rather than adopting TradingView's `lightweight-charts` or building on WebGL.

## Considered Options

- **TradingView `lightweight-charts`**: Rejected because we want full ownership of the rendering pipeline and mouse/trackpad zoom and pan ergonomics without fighting library abstractions.
- **WebGL / WebGL2**: Rejected because viewport-culled Canvas 2D already sustains 60–120fps for thousands of candles while providing crisp native text rendering for price/time axes and crosshairs without a hybrid rendering stack.
