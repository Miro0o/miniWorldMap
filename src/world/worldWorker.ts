import { compute, type ComputationRequest, type ComputationResponse } from './computation';

self.onmessage = (event: MessageEvent<ComputationRequest>) => {
	const task = event.data;
	let response: ComputationResponse;
	try {
		const result = compute(task, task.reportProgress ? (stage) => self.postMessage({ id: task.id, stage }) : undefined);
		response = { id: task.id, result };
	} catch (error) {
		response = { id: task.id, error: error instanceof Error ? error.message : String(error) };
	}
	self.postMessage(response);
};
