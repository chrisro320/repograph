import { assets as enAssets } from './messages/en/assets';
import { assets as zhCNAssets } from './messages/zh-CN/assets';
import { assets as zhTWAssets } from './messages/zh-TW/assets';

export const noCategoryReasons = new Set([enAssets, zhCNAssets, zhTWAssets].map(assets => assets.dispute.noSuitableCategory.replace(/[。.!！]+$/, '')));
