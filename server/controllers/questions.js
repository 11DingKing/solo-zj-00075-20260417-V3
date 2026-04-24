const Question = require('../models/question');
const User = require('../models/user');
const { body } = require('express-validator');
const { asyncWrapper, parsePagination } = require('../utils');
const { cacheCount, getCachedCount, invalidateCountCache } = require('../utils/redis');

const CACHE_KEY_PREFIX = 'questions:count';
const CACHE_TTL = 30;

const collectAllAuthorIds = (questions) => {
  const authorIds = new Set();
  
  questions.forEach(question => {
    if (question.author) {
      authorIds.add(question.author.toString());
    }
    
    if (question.comments && Array.isArray(question.comments)) {
      question.comments.forEach(comment => {
        if (comment.author) {
          authorIds.add(comment.author.toString());
        }
      });
    }
    
    if (question.answers && Array.isArray(question.answers)) {
      question.answers.forEach(answer => {
        if (answer.author) {
          authorIds.add(answer.author.toString());
        }
        
        if (answer.comments && Array.isArray(answer.comments)) {
          answer.comments.forEach(comment => {
            if (comment.author) {
              authorIds.add(comment.author.toString());
            }
          });
        }
      });
    }
  });
  
  return Array.from(authorIds);
};

const convertUserToJSON = (userDoc, includeRole = true) => {
  const userObj = userDoc.toObject();
  const result = {
    id: userObj._id.toString(),
    username: userObj.username,
    profilePhoto: userObj.profilePhoto,
    created: userObj.created
  };
  
  if (includeRole && userObj.role) {
    result.role = userObj.role;
  }
  
  return result;
};

const convertCommentToJSON = (comment, authorsMap) => {
  const commentObj = comment.toObject ? comment.toObject() : { ...comment };
  const result = {
    id: commentObj._id.toString(),
    body: commentObj.body,
    created: commentObj.created
  };
  
  if (commentObj.author && authorsMap.has(commentObj.author.toString())) {
    result.author = authorsMap.get(commentObj.author.toString());
  }
  
  return result;
};

const convertAnswerToJSON = (answer, authorsMap) => {
  const answerObj = answer.toObject ? answer.toObject() : { ...answer };
  const result = {
    id: answerObj._id.toString(),
    text: answerObj.text,
    score: answerObj.score,
    created: answerObj.created
  };
  
  if (answerObj.author && authorsMap.has(answerObj.author.toString())) {
    result.author = authorsMap.get(answerObj.author.toString());
  }
  
  if (answerObj.votes && Array.isArray(answerObj.votes)) {
    result.votes = answerObj.votes.map(vote => ({
      user: vote.user,
      vote: vote.vote
    }));
  } else {
    result.votes = [];
  }
  
  if (answerObj.comments && Array.isArray(answerObj.comments)) {
    result.comments = answerObj.comments.map(comment => convertCommentToJSON(comment, authorsMap));
  } else {
    result.comments = [];
  }
  
  return result;
};

const convertQuestionToJSON = (question, authorsMap, questionAuthorId) => {
  const questionObj = question.toObject ? question.toObject() : { ...question };
  const result = {
    id: questionObj._id.toString(),
    title: questionObj.title,
    text: questionObj.text,
    tags: questionObj.tags || [],
    score: questionObj.score,
    created: questionObj.created,
    views: questionObj.views
  };
  
  if (questionObj.author && authorsMap.has(questionObj.author.toString())) {
    result.author = authorsMap.get(questionObj.author.toString());
  }
  
  if (questionObj.votes && Array.isArray(questionObj.votes)) {
    result.votes = questionObj.votes.map(vote => ({
      user: vote.user,
      vote: vote.vote
    }));
  } else {
    result.votes = [];
  }
  
  if (questionObj.comments && Array.isArray(questionObj.comments)) {
    result.comments = questionObj.comments.map(comment => convertCommentToJSON(comment, authorsMap));
  } else {
    result.comments = [];
  }
  
  if (questionObj.answers && Array.isArray(questionObj.answers)) {
    result.answers = questionObj.answers.map(answer => convertAnswerToJSON(answer, authorsMap));
  } else {
    result.answers = [];
  }
  
  return result;
};

const populateQuestionsWithAuthors = async (questions) => {
  if (questions.length === 0) {
    return [];
  }
  
  const authorIds = collectAllAuthorIds(questions);
  
  if (authorIds.length === 0) {
    return questions.map(q => {
      const emptyMap = new Map();
      return convertQuestionToJSON(q, emptyMap, null);
    });
  }
  
  const authors = await User.find({ _id: { $in: authorIds } });
  
  const authorsMapWithRole = new Map();
  const authorsMapWithoutRole = new Map();
  
  authors.forEach(author => {
    const authorId = author._id.toString();
    authorsMapWithRole.set(authorId, convertUserToJSON(author, true));
    authorsMapWithoutRole.set(authorId, convertUserToJSON(author, false));
  });
  
  return questions.map(question => {
    const questionAuthorId = question.author ? question.author.toString() : null;
    
    const mergedAuthorsMap = new Map();
    
    authorsMapWithoutRole.forEach((value, key) => {
      mergedAuthorsMap.set(key, value);
    });
    
    if (questionAuthorId && authorsMapWithRole.has(questionAuthorId)) {
      mergedAuthorsMap.set(questionAuthorId, authorsMapWithRole.get(questionAuthorId));
    }
    
    return convertQuestionToJSON(question, mergedAuthorsMap, questionAuthorId);
  });
};

const getCountWithCache = async (cacheKey, query) => {
  let count = await getCachedCount(cacheKey);
  
  if (count === null) {
    count = await Question.countDocuments(query);
    await cacheCount(cacheKey, count, CACHE_TTL);
  }
  
  return count;
};

exports.loadQuestions = async (req, res, next, id) => {
  try {
    const question = await Question.findById(id);
    if (!question) return res.status(404).json({ message: 'Question not found.' });
    
    const populatedQuestions = await populateQuestionsWithAuthors([question]);
    req.question = populatedQuestions[0];
  } catch (error) {
    if (error.name === 'CastError')
      return res.status(400).json({ message: 'Invalid question id.' });
    return next(error);
  }
  next();
};

exports.createQuestion = asyncWrapper(async (req, res) => {
  const { title, tags, text } = req.body;
  const author = req.user.id;
  const question = await Question.create({
    title,
    author,
    tags,
    text
  });
  
  await invalidateCountCache(`${CACHE_KEY_PREFIX}:*`);
  
  const populatedQuestions = await populateQuestionsWithAuthors([question]);
  res.status(201).json(populatedQuestions[0]);
});

exports.show = asyncWrapper(async (req, res) => {
  const { id } = req.question;
  const question = await Question.findByIdAndUpdate(
    id,
    { $inc: { views: 1 } },
    { new: true }
  );
  
  const populatedQuestions = await populateQuestionsWithAuthors([question]);
  res.json(populatedQuestions[0]);
});

exports.listQuestions = asyncWrapper(async (req, res) => {
  const { sortType = '-score' } = req.body;
  const cacheKey = `${CACHE_KEY_PREFIX}:all:${sortType}`;
  
  await getCountWithCache(cacheKey, {});
  
  const questions = await Question.find({}).sort(sortType);
  const populatedQuestions = await populateQuestionsWithAuthors(questions);
  res.json(populatedQuestions);
});

exports.listByTags = asyncWrapper(async (req, res) => {
  const { sortType = '-score', tags } = req.params;
  const tagsArray = tags.split(',');
  const query = { tags: { $all: tagsArray } };
  const cacheKey = `${CACHE_KEY_PREFIX}:tags:${tags}:${sortType}`;
  
  await getCountWithCache(cacheKey, query);
  
  const questions = await Question.find(query).sort(sortType);
  const populatedQuestions = await populateQuestionsWithAuthors(questions);
  res.json(populatedQuestions);
});

exports.listByUser = asyncWrapper(async (req, res) => {
  const { username } = req.params;
  const { sortType } = parsePagination(req, 10, '-created');
  
  const author = await User.findOne({ username });
  if (!author) {
    return res.status(404).json({ message: 'User not found.' });
  }
  
  const query = { author: author.id };
  const cacheKey = `${CACHE_KEY_PREFIX}:user:${username}:${sortType}`;
  
  await getCountWithCache(cacheKey, query);
  
  const questions = await Question.find(query).sort(sortType).limit(10);
  const populatedQuestions = await populateQuestionsWithAuthors(questions);
  res.json(populatedQuestions);
});

exports.removeQuestion = asyncWrapper(async (req, res) => {
  await req.question.remove();
  await invalidateCountCache(`${CACHE_KEY_PREFIX}:*`);
  res.json({ message: 'Your question successfully deleted.' });
});

exports.loadComment = async (req, res, next, id) => {
  try {
    const comment = await req.question.comments.id(id);
    if (!comment) return res.status(404).json({ message: 'Comment not found.' });
    req.comment = comment;
  } catch (error) {
    if (error.name === 'CastError') return res.status(400).json({ message: 'Invalid comment id.' });
    return next(error);
  }
  next();
};

exports.questionValidate = [
  body('title')
    .exists()
    .trim()
    .withMessage('is required')

    .notEmpty()
    .withMessage('cannot be blank')

    .isLength({ max: 180 })
    .withMessage('must be at most 180 characters long'),

  body('text')
    .exists()
    .trim()
    .withMessage('is required')

    .isLength({ min: 10 })
    .withMessage('must be at least 10 characters long')

    .isLength({ max: 5000 })
    .withMessage('must be at most 5000 characters long'),

  body('tags').exists().withMessage('is required')
];
