declare module 'littlejsengine' {
  export let mainCanvas: HTMLCanvasElement;
  export let mainContext: CanvasRenderingContext2D;
  export let timeDelta: number;
  export function setEngineManualStep(value: boolean): void;
  export function setEngineVariableStep(value: boolean): void;
  export function setShowSplashScreen(value: boolean): void;
  export function setGLEnable(value: boolean): void;
  export function setInputPreventDefault(value: boolean): void;
  export function setCanvasPixelated(value: boolean): void;
  export function setCanvasPixelRatio(value: number): void;
  export function setGamepadsEnable(value: boolean): void;
  export function setTouchInputEnable(value: boolean): void;
  export function setSoundEnable(value: boolean): void;
  export function engineInit(
    init: () => void | Promise<void>,
    update: () => void,
    post: () => void,
    render: () => void,
    afterRender: () => void,
    images: string[],
    root: HTMLElement,
  ): Promise<void>;
}
