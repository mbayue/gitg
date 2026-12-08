// A worker module that fails to evaluate, so the pool sees a pre-ready error.
throw new Error('compute test worker failed to spawn');
