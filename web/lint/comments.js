export const commentRule = {
  meta: { type: 'problem', messages: { comment: '不准寫程式註解。' } },
  create(context) {
    const comments = context.sourceCode.getAllComments?.() ?? context.sourceCode.comments ?? [];
    return {
      [context.sourceCode.getAllComments ? 'Program' : 'StyleSheet']() {
        for (const comment of comments) context.report({ loc: comment.loc, messageId: 'comment' });
      },
    };
  },
};
