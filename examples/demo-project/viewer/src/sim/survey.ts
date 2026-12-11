import { mountChart } from '../render/chartView';

export const createSurvey = () => ({ status: 'ready', render: mountChart });
