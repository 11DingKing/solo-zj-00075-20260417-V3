const Question = require('../models/question');
const User = require('../models/user');
const { body } = require('express-validator');
const { asyncWrapper, parsePagination } = require('../utils');
const { cacheCount, getCachedCount, invalidateCountCache } = require('../utils/redis');

const CACHE_KEY_PREFIX = 'questions:count';
const CACHE_TTL = 30;

const collectAuthorIds = (questions) => {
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

const mapAuthorsToQuestions = (questions, authorsMap) => {
  return questions.map(question => {
    const questionObj = question.toObject();
    
    if (questionObj.author && authorsMap.has(questionObj.author.toString())) {
      questionObj.author = authorsMap.get(questionObj.author.toString());
    }
    
    if (questionObj.comments && Array.isArray(questionObj.comments)) {
      questionObj.comments = questionObj.comments.map(comment => {
        if (comment.author && authorsMap.has(comment.author.toString())) {
          comment.author = authorsMap.get(comment.author.toString());
        }
        return comment;
      });
    }
    
    if (questionObj.answers && Array.isArray(questionObj.answers)) {
      questionObj.answers = questionObj.answers.map(answer => {
        if (answer.author && authorsMap.has(answer.author.toString())) {
          answer.author = authorsMap.get(answer.author.toString());
        }
        
        if (answer.comments && Array.isArray(answer.comments)) {
          answer.comments = answer.comments.map(comment => {
            if (comment.author && authorsMap.has(comment.author.toString())) {
              comment.author = authorsMap.get(comment.author.toString());
            }
            return comment;
          });
        }
        
        return answer;
      });
    }
    
    return questionObj;
  });
};

const transformQuestionToJSON = (questionObj) => {
  const obj = { ...questionObj, id: questionObj._id };
  delete obj._id;
  delete obj.__v;
  
  if (obj.author) {
    obj.author = { ...obj.author, id: obj.author._id };
    delete obj.author._id;
    delete obj.author.__v;
    delete obj.author.password;
  }
  
  if (obj.comments && Array.isArray(obj.comments)) {
    obj.comments = obj.comments.map(comment => {
      const commentObj = { ...comment, id: comment._id };
      delete commentObj._id;
      if (commentObj.author) {
        commentObj.author = { ...commentObj.author, id: commentObj.author._id };
        delete commentObj.author._id;
        delete commentObj.author.__v;
        delete commentObj.author.password;
      }
      return commentObj;
    });
  }
  
  if (obj.answers && Array.isArray(obj.answers)) {
    obj.answers = obj.answers.map(answer => {
      const answerObj = { ...answer, id: answer._id };
      delete answerObj._id;
      if (answerObj.author) {
        answerObj.author = { ...answerObj.author, id: answerObj.author._id };
        delete answerObj.author._id;
        delete answerObj.author.__v;
        delete answerObj.author.password;
      }
      
      if (answerObj.comments && Array.isArray(answerObj.comments)) {
        answerObj.comments = answerObj.comments.map(comment => {
          const commentObj = { ...comment, id: comment._id };
          delete commentObj._id;
          if (commentObj.author) {
            commentObj.author = { ...commentObj.author, id: commentObj.author._id };
            delete commentObj.author._id;
            delete commentObj.author.__v;
            delete commentObj.author.password;
          }
          return commentObj;
        });
      }
      
      return answerObj;
    });
  }
  
  if (obj.votes && Array.isArray(obj.votes)) {
    obj.votes = obj.votes.map(vote => {
      return { ...vote };
    });
  }
  
  return obj;
};

const getQuestionsWithAuthors = async (query, sortType, limit = null) => {
  let questionsQuery = Question.find(query).sort(sortType);
  if (limit) {
    questionsQuery = questionsQuery.limit(limit);
  }
  
  const questions = await questionsQuery;
  
  if (questions.length === 0) {
    return [];
  }
  
  const authorIds = collectAuthorIds(questions);
  
  if (authorIds.length === 0) {
    return questions.map(q => transformQuestionToJSON(q.toObject()));
  }
  
  const authors = await User.find({ _id: { $in: authorIds } });
  const authorsMap = new Map();
  authors.forEach(author => {
    authorsMap.set(author._id.toString(), author.toObject());
  });
  
  const mappedQuestions = mapAuthorsToQuestions(questions, authorsMap);
  
  return mappedQuestions.map(q => transformQuestionToJSON(q));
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
    let question = await Question.findById(id);
    if (!question) return res.status(404).json({ message: 'Question not found.' });
    
    const authorIds = collectAuthorIds([question]);
    if (authorIds.length > 0) {
      const authors = await User.find({ _id: { $in: authorIds } });
      const authorsMap = new Map();
      authors.forEach(author => {
        authorsMap.set(author._id.toString(), author.toObject());
      });
      
      const mappedQuestions = mapAuthorsToQuestions([question], authorsMap);
      question = transformQuestionToJSON(mappedQuestions[0]);
    }
    
    req.question = question;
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
  
  const authorIds = collectAuthorIds([question]);
  if (authorIds.length > 0) {
    const authors = await User.find({ _id: { $in: authorIds } });
    const authorsMap = new Map();
    authors.forEach(a => {
      authorsMap.set(a._id.toString(), a.toObject());
    });
    
    const mappedQuestions = mapAuthorsToQuestions([question], authorsMap);
    const transformedQuestion = transformQuestionToJSON(mappedQuestions[0]);
    res.status(201).json(transformedQuestion);
  } else {
    res.status(201).json(question);
  }
});

exports.show = asyncWrapper(async (req, res) => {
  const { id } = req.question;
  const question = await Question.findByIdAndUpdate(
    id,
    { $inc: { views: 1 } },
    { new: true }
  );
  
  const authorIds = collectAuthorIds([question]);
  if (authorIds.length > 0) {
    const authors = await User.find({ _id: { $in: authorIds } });
    const authorsMap = new Map();
    authors.forEach(author => {
      authorsMap.set(author._id.toString(), author.toObject());
    });
    
    const mappedQuestions = mapAuthorsToQuestions([question], authorsMap);
    const transformedQuestion = transformQuestionToJSON(mappedQuestions[0]);
    res.json(transformedQuestion);
  } else {
    res.json(question);
  }
});

exports.listQuestions = asyncWrapper(async (req, res) => {
  const { sortType = '-score' } = req.body;
  const cacheKey = `${CACHE_KEY_PREFIX}:all:${sortType}`;
  
  await getCountWithCache(cacheKey, {});
  
  const questions = await getQuestionsWithAuthors({}, sortType);
  res.json(questions);
});

exports.listByTags = asyncWrapper(async (req, res) => {
  const { sortType = '-score', tags } = req.params;
  const tagsArray = tags.split(',');
  const query = { tags: { $all: tagsArray } };
  const cacheKey = `${CACHE_KEY_PREFIX}:tags:${tags}:${sortType}`;
  
  await getCountWithCache(cacheKey, query);
  
  const questions = await getQuestionsWithAuthors(query, sortType);
  res.json(questions);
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
  
  const questions = await getQuestionsWithAuthors(query, sortType, 10);
  res.json(questions);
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
