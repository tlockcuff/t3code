export type KokoroWorkerRequest =
  | { readonly type: "load"; readonly requestId: number; readonly wasmPaths: string }
  | {
      readonly type: "generate";
      readonly requestId: number;
      readonly text: string;
      readonly voice: string;
      readonly speed: number;
      readonly wasmPaths: string;
    };

export type KokoroWorkerResponse =
  | { readonly type: "progress"; readonly loaded: number; readonly total: number }
  | { readonly type: "ready"; readonly requestId: number }
  /** How many clips this reply will produce, so the UI can show real progress. */
  | { readonly type: "chunk-count"; readonly requestId: number; readonly count: number }
  | {
      readonly type: "chunk";
      readonly requestId: number;
      readonly samples: Float32Array;
      readonly sampleRate: number;
    }
  | { readonly type: "done"; readonly requestId: number }
  | { readonly type: "error"; readonly requestId: number; readonly message: string };
